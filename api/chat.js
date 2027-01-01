const CHAT_MODELS = ['gemini-3-flash-preview', 'gemini-3.5-flash-lite'];
const IMAGE_MODELS = ['gemini-3.1-flash-image'];

const MAX_MESSAGES = 20;
const MAX_TEXT = 20000;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif'];

function clean(val) {
  return typeof val === 'string' ? val.slice(0, MAX_TEXT).trim() : '';
}

async function callGemini(models, body, apiKey) {
  let lastErr = null;
  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await r.json().catch(() => ({}));
      if (r.ok) return data;
      lastErr = { status: r.status, message: data?.error?.message || `HTTP ${r.status}` };
      if (![404, 429, 500, 503, 504].includes(r.status)) break;
    } catch (e) {
      lastErr = { status: 502, message: e.message };
    }
  }
  throw lastErr || { status: 502, message: 'Gemini request failed' };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'GEMINI_API_KEY is not set in Vercel.' });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const isImage = body.type === 'image';

  try {
    if (isImage) {
      const prompt = clean(body.prompt);
      if (!prompt) return res.status(400).json({ error: 'Please describe the picture you want.' });

      const parts = [{ text: prompt }];
      if (body.image) {
        if (!IMAGE_TYPES.includes(body.image.mimeType) || typeof body.image.data !== 'string') {
          return res.status(400).json({ error: 'That picture format is not supported.' });
        }
        parts.push({ inlineData: { mimeType: body.image.mimeType, data: body.image.data } });
      }

      const data = await callGemini(
        IMAGE_MODELS,
        {
          contents: [{ role: 'user', parts }],
          generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
        },
        apiKey
      );

      const outParts = data?.candidates?.[0]?.content?.parts || [];
      const pic = outParts.find((p) => p.inlineData?.data)?.inlineData;
      const text = outParts.find((p) => p.text && !p.thought)?.text;

      return res.status(200).json({
        text: text || (pic ? 'Here is your picture:' : 'Could not generate that image right now.'),
        image: pic ? `data:${pic.mimeType};base64,${pic.data}` : undefined,
      });
    }

    // Chat mode
    const raw = Array.isArray(body.messages) ? body.messages : [];
    const contents = raw
      .slice(-MAX_MESSAGES)
      .map((m) => ({
        role: m?.role === 'user' ? 'user' : 'model',
        parts: [{ text: clean(m?.text) }],
      }))
      .filter((m) => m.parts[0].text);

    while (contents[0]?.role === 'model') contents.shift();
    if (contents[contents.length - 1]?.role !== 'user') {
      return res.status(400).json({ error: 'Please type a message first.' });
    }

    const clock = clean(body.clock).replace(/\s+/g, ' ').slice(0, 150);
    const data = await callGemini(
      CHAT_MODELS,
      {
        contents,
        systemInstruction: {
          parts: [
            {
              text:
                'You are superdoor AI, a fast and friendly AI assistant. ' +
                'Write clearly in plain text. Use **bold** sparingly, and backticks only around code. ' +
                (clock ? `Exact live clock: ${clock}` : ''),
            },
          ],
        },
      },
      apiKey
    );

    const text = data?.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text;
    if (!text) {
      return res.status(422).json({ error: "I can't answer that one. Try asking it another way." });
    }
    return res.status(200).json({ text });
  } catch (err) {
    console.error('Gemini error:', err);
    if (err?.status === 429) {
      return res.status(429).json({
        error: isImage
          ? "Pictures aren't available right now because the Gemini image limit has been reached."
          : 'The AI has reached its usage limit. Please try again in a minute.',
      });
    }
    return res.status(502).json({ error: 'The AI is not responding right now. Please try again.' });
  }
}
