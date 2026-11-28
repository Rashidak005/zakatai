"""
ZakatAI AI Agent Backend (Flask + Groq)
---------------------------------------
Provides a simple REST API that recommends the best verified charity cause
in Pakistan for a donor's Zakat/Sadaqah contribution.

Design notes:
- Uses plain functions only (no classes) for simplicity.
- Reads GROQ_API_KEY from the root .env file.
- Falls back to a deterministic rule-based recommendation if the Groq API
  is unavailable, unconfigured, or returns an unexpected response.
"""

import json
import os
from pathlib import Path

from dotenv import load_dotenv
from flask import Flask, jsonify, request
from flask_cors import CORS
from groq import Groq

# Load environment variables from the project root .env file
ROOT_ENV_PATH = Path(__file__).resolve().parent.parent / ".env"
load_dotenv(dotenv_path=ROOT_ENV_PATH)

# Currently supported Groq model (configurable via GROQ_MODEL in .env if needed)
GROQ_MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-20b")

app = Flask(__name__)
# Allow requests from the local frontend server (e.g., http://localhost:8000)
CORS(app)


def parse_positive_float(value):
    """Converts a value to a positive float, or returns None if invalid."""
    try:
        num = float(value)
        if num > 0:
            return num
        return None
    except (TypeError, ValueError):
        return None


def parse_total_received(cause):
    """Safely extracts totalReceived as a float/int for sorting in fallback mode."""
    raw = cause.get("totalReceived", 0)
    try:
        return float(raw)
    except (TypeError, ValueError):
        return 0.0


def normalize_causes(raw_causes):
    """
    Validates and cleans the incoming list of causes from the frontend.
    Only active causes with a valid integer id and name are kept.
    """
    if not isinstance(raw_causes, list):
        return []

    cleaned = []
    for item in raw_causes:
        if not isinstance(item, dict):
            continue

        # Skip inactive causes (default to True if flag omitted)
        if item.get("active", True) is False:
            continue

        try:
            cause_id = int(item["id"])
        except (KeyError, TypeError, ValueError):
            continue

        name = str(item.get("name", "")).strip()
        category = str(item.get("category", "general")).strip() or "general"
        if not name:
            continue

        cleaned.append(
            {
                "id": cause_id,
                "name": name,
                "category": category,
                "totalReceived": parse_total_received(item),
                "totalDisbursed": parse_total_received(
                    {"totalReceived": item.get("totalDisbursed", 0)}
                ),
            }
        )

    return cleaned


def rule_based_recommend(causes, preferred_category, amount_pkr):
    """
    Simple, reliable fallback recommender when the AI service cannot be used.
    1. If a preferred category matches any active cause, pick the matching cause
       with the lowest totalReceived so underfunded causes get help first.
    2. Otherwise, pick the active cause with the lowest totalReceived overall.
    """
    pref = (preferred_category or "").strip().lower()

    if pref:
        category_matches = [
            c for c in causes if c["category"].strip().lower() == pref
        ]
        if category_matches:
            best = min(category_matches, key=lambda c: c["totalReceived"])
            return {
                "causeId": best["id"],
                "reason": (
                    f"{best['name']} matches your '{best['category']}' preference "
                    f"and currently has the greatest funding need for your Rs {amount_pkr:,.0f} gift."
                ),
                "source": "fallback",
            }

    best = min(causes, key=lambda c: c["totalReceived"])
    return {
        "causeId": best["id"],
        "reason": (
            f"{best['name']} ({best['category']}) currently has the lowest funds raised, "
            f"so your Rs {amount_pkr:,.0f} donation will make an immediate impact."
        ),
        "source": "fallback",
    }


def ask_groq_for_cause(causes, preferred_category, amount_pkr):
    """
    Calls the Groq LLM API to pick the best verified cause and generate a kind,
    short explanation. Returns a dict {causeId, reason, source} or raises an error.
    """
    api_key = (os.getenv("GROQ_API_KEY") or "").strip()
    if not api_key or api_key == "your_groq_api_key_here":
        raise ValueError("GROQ_API_KEY is missing or still a placeholder.")

    client = Groq(api_key=api_key)

    causes_summary = json.dumps(causes, indent=2)
    category_text = (
        preferred_category.strip()
        if preferred_category and preferred_category.strip()
        else "No specific preference (choose the most impactful cause)"
    )

    system_prompt = (
        "You are ZakatAI, a compassionate and transparent charity advisor for Pakistan. "
        "You help donors choose the most impactful verified cause for their Zakat or Sadaqah. "
        "You MUST respond ONLY with a valid JSON object containing exactly two keys: "
        '"causeId" (integer matching one of the provided cause IDs) and '
        '"reason" (a warm, concise 1-2 sentence explanation).'
    )

    user_prompt = (
        f"Donation amount: Rs {amount_pkr:,.0f}\n"
        f"Donor preferred category: {category_text}\n\n"
        f"Available verified causes:\n{causes_summary}\n\n"
        "Pick the single best causeId from the list above. "
        "Favor the donor's preferred category if provided, and consider causes "
        "with lower totalReceived so funding stays balanced. "
        'Return ONLY JSON like: {"causeId": 0, "reason": "..."}'
    )

    completion = client.chat.completions.create(
        model=GROQ_MODEL,
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        temperature=0.3,
        max_tokens=200,
        response_format={"type": "json_object"},
    )

    raw_text = (completion.choices[0].message.content or "").strip()
    # Strip markdown code fences if a model wraps JSON in ```json ... ```
    if raw_text.startswith("```"):
        lines = raw_text.splitlines()
        raw_text = "\n".join(lines[1:-1] if lines[-1].strip() == "```" else lines[1:]).strip()
    parsed = json.loads(raw_text)

    chosen_id = int(parsed["causeId"])
    reason = str(parsed.get("reason", "")).strip()

    # Verify the AI returned an ID that actually exists in the active causes list
    valid_ids = {c["id"] for c in causes}
    if chosen_id not in valid_ids:
        raise ValueError(f"AI returned invalid causeId: {chosen_id}")

    if not reason:
        raise ValueError("AI returned an empty reason.")

    return {
        "causeId": chosen_id,
        "reason": reason,
        "source": "ai",
    }


@app.route("/health", methods=["GET"])
def health_check():
    """Simple health check endpoint to verify the backend is running."""
    has_key = bool((os.getenv("GROQ_API_KEY") or "").strip())
    return jsonify({"status": "ok", "model": GROQ_MODEL, "groqConfigured": has_key})


@app.route("/recommend", methods=["POST"])
def recommend_cause():
    """
    POST /recommend
    Expected JSON body:
    {
      "amountPkr": 5000,         (also accepts "amount")
      "category": "medical",     (optional)
      "causes": [ { "id": 0, "name": "...", "category": "...", "totalReceived": "..." }, ... ]
    }
    Returns JSON: { "causeId": <int>, "reason": "<str>", "source": "ai"|"fallback" }
    """
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "Request body must be valid JSON."}), 400

    # Accept either amountPkr or amount for convenience
    raw_amount = data.get("amountPkr", data.get("amount"))
    amount_pkr = parse_positive_float(raw_amount)
    if amount_pkr is None:
        return jsonify(
            {"error": "Please provide a valid donation amount greater than 0 in Rs."}
        ), 400

    causes = normalize_causes(data.get("causes"))
    if not causes:
        return jsonify(
            {"error": "Please provide a non-empty list of active causes."}
        ), 400

    preferred_category = str(data.get("category") or "").strip()

    try:
        result = ask_groq_for_cause(causes, preferred_category, amount_pkr)
        return jsonify(result), 200
    except Exception as exc:
        # Log the error on the server, then seamlessly fall back so the demo never breaks
        print(f"[ZakatAI] Groq call failed, using fallback. Reason: {exc}")
        fallback_result = rule_based_recommend(causes, preferred_category, amount_pkr)
        return jsonify(fallback_result), 200


if __name__ == "__main__":
    port = int(os.getenv("PORT", "5000"))
    print(f"Starting ZakatAI AI Backend on http://127.0.0.1:{port}")
    app.run(host="127.0.0.1", port=port, debug=False)
