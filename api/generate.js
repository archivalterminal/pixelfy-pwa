export const config = { api: { bodyParser: false } };

import formidable from "formidable";

function parseForm(req) {
  const form = formidable({ multiples: false });
  return new Promise((resolve, reject) => {
    form.parse(req, (err, fields, files) => {
      if (err) reject(err);
      else resolve({ fields, files });
    });
  });
}

async function fileToBase64DataUrl(file) {
  const fs = await import("fs/promises");
  const buf = await fs.readFile(file.filepath);
  return `data:${file.mimetype};base64,${buf.toString("base64")}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const token = process.env.REPLICATE_API_TOKEN;
  if (!token) return res.status(500).json({ error: "Missing REPLICATE_API_TOKEN in Vercel env" });

  try {
    const { fields, files } = await parseForm(req);

    const style = (fields.style || "instagram").toString();
    const file = files.file;

    if (!file) return res.status(400).json({ error: "No file provided (field name: file)" });

    const image = await fileToBase64DataUrl(file);

    // Модель можно поменять позже. Сейчас — рабочий MVP.
    const prompt =
      style === "anime"
        ? "Turn the provided photo into a clean anime avatar portrait. Keep identity, high quality, simple background."
        : style === "pixel"
        ? "Turn the provided photo into a pixel-art avatar portrait. Keep identity, clean look, simple background."
        : "Turn the provided photo into a stylish instagram avatar portrait. Keep identity, high quality, simple background.";

    // 1) Create prediction
    const createResp = await fetch("https://api.replicate.com/v1/predictions", {
      method: "POST",
      headers: {
        Authorization: `Token ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        // Пример модели для image-to-image / stylize.
        // Если эта конкретная модель не доступна на твоём аккаунте — я быстро заменю на другую.
        version: "db21e45d3f7023abc2a46ee38a23973f6dce90f8e1fda3f8a0d0a7f620951c54",
        input: {
          prompt,
          image,
          strength: 0.6,
          guidance_scale: 7.5,
          num_inference_steps: 30,
        },
      }),
    });

    const created = await createResp.json().catch(() => ({}));
    if (!createResp.ok) {
      return res.status(createResp.status).json({ error: created?.detail || created?.error || "Replicate create failed" });
    }

    // 2) Poll until done
    let pred = created;
    for (let i = 0; i < 45; i++) {
      if (pred.status === "succeeded") break;
      if (pred.status === "failed" || pred.status === "canceled") {
        return res.status(500).json({ error: pred?.error || "Prediction failed" });
      }
      await sleep(2000);
      const r = await fetch(`https://api.replicate.com/v1/predictions/${pred.id}`, {
        headers: { Authorization: `Token ${token}` },
      });
      pred = await r.json();
    }

    if (pred.status !== "succeeded") {
      return res.status(504).json({ error: "Timed out waiting for result" });
    }

    const out = pred.output;
    const url = Array.isArray(out) ? out[out.length - 1] : out;

    return res.status(200).json({ url });
  } catch (e) {
    return res.status(500).json({ error: "Server error", message: String(e?.message || e) });
  }
}
