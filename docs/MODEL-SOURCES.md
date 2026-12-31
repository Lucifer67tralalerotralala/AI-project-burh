# Model catalogue source notes

Checked against Google's public Gemini API documentation on 2026-10-31. The app deliberately uses a short allowlist instead of assuming every model returned by the API is free.

- `gemini-3.5-flash-lite`: Google lists Standard Free Tier input and output as free of charge. Supported thinking levels: `minimal`, `low`, `medium`, `high`.
- `gemini-3.1-flash-lite`: Google lists Standard Free Tier input and output as free of charge. The current thinking-level guide does not expose a selector for this model.
- `gemini-2.5-flash`: Google lists Standard Free Tier input and output as free of charge. Supported thinking levels: `low`, `medium`, `high`.
- `gemini-3.8-flash`: GA since 2026-09-02. Google's model page lists paid pricing only (intro $0.75 / $3.75 per 1M tokens until 2026-12-31, then $1.50 / $7.50). Input limit 1,048,576, output limit 65,536. Thinking levels `low`, `medium`, `high`; `minimal` returns an error. Shown in the app as a paid model.
- `gemini-3.6-flash` is intentionally excluded from the app's free-model allowlist per the requested conservative model selection. It is not hard-coded into the UI or backend.

Free-tier access, quotas, rate limits, project billing state, and model availability can change or differ by account. The model picker only shows these documented candidates when the API key's model listing confirms that the model is available. This is not a guarantee that a user's project will never encounter a quota or billing error.

Official source pages:

1. https://ai.google.dev/gemini-api/docs/models
2. https://ai.google.dev/gemini-api/docs/pricing
3. https://ai.google.dev/gemini-api/docs/thinking
4. https://ai.google.dev/api/models
5. https://ai.google.dev/gemini-api/docs/function-calling
6. https://ai.google.dev/gemini-api/docs/streaming
