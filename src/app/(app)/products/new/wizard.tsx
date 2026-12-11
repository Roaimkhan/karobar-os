"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * Product intake: one photo + real facts.
 *
 * The browser uploads the photo directly to Supabase Storage via a signed URL —
 * the image never passes through our server, and only the resulting path is sent
 * to the API. Nothing about price/stock/material is inferred or defaulted.
 */

type Caps = { geminiConfigured: boolean; imageModel: string | null };

export function NewProductWizard({ caps }: { caps: Caps }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState<"idle" | "uploading" | "creating" | "generating">("idle");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string>("");

  const [form, setForm] = useState({
    title_hint: "",
    category: "",
    notes: "",
    materials: "",
    price: "",
    stock: "",
    weight: "",
    sku: "",
  });

  function onPickFile(f: File | null) {
    setError(null);
    setFile(f);
    setPreview(f ? URL.createObjectURL(f) : null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!file) return setError("Add a photo of the product first.");
    if (!form.title_hint.trim()) return setError("Give the product a working title.");

    try {
      // 1. Ask for a scoped upload URL.
      setBusy("uploading");
      setProgress("Preparing upload…");
      const signRes = await fetch("/api/v1/uploads/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, content_type: file.type || "image/jpeg" }),
      });
      const signJson = await signRes.json();
      if (!signRes.ok) throw new Error(signJson?.error?.message ?? "Could not prepare the upload.");

      // 2. Upload straight to Storage.
      setProgress("Uploading your photo…");
      const upRes = await fetch(signJson.data.signed_url, {
        method: "PUT",
        headers: { "Content-Type": file.type || "image/jpeg" },
        body: file,
      });
      if (!upRes.ok) throw new Error("The photo upload failed. Please try a smaller image.");

      // 3. Create the product with merchant facts only.
      setBusy("creating");
      setProgress("Saving your product details…");
      const materials = form.materials
        .split(",")
        .map((m) => m.trim())
        .filter(Boolean);

      const createRes = await fetch("/api/v1/products", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          title_hint: form.title_hint.trim(),
          category: form.category.trim() || undefined,
          notes: form.notes.trim() || undefined,
          materials,
          price_minor: form.price ? Math.round(Number(form.price) * 100) : undefined,
          currency: "PKR",
          stock_quantity: form.stock ? Number(form.stock) : undefined,
          weight_grams: form.weight ? Number(form.weight) : undefined,
          sku: form.sku.trim() || undefined,
          source_image_path: signJson.data.path,
        }),
      });
      const createJson = await createRes.json();
      if (!createRes.ok) throw new Error(createJson?.error?.message ?? "Could not save the product.");
      const productId = createJson.data.product_id;

      // 4. Kick off generation (works with or without Gemini).
      setBusy("generating");
      setProgress(
        caps.geminiConfigured
          ? "Drafting your listing and shooting studio photos… this can take up to a minute."
          : "Drafting your listing from your photo and facts…",
      );
      const genRes = await fetch(`/api/v1/products/${productId}/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ force_regenerate: false }),
      });
      const genJson = await genRes.json();

      // Generation problems are shown on the review screen, not blocking here.
      if (!genRes.ok) {
        router.push(`/products/${productId}?gen_error=${encodeURIComponent(genJson?.error?.code ?? "failed")}`);
        return;
      }
      router.push(`/products/${productId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setBusy("idle");
      setProgress("");
    }
  }

  const disabled = busy !== "idle";

  return (
    <form onSubmit={submit}>
      {!caps.geminiConfigured ? (
        <div className="notice" style={{ marginBottom: 18 }}>
          <strong>AI studio photos are waiting on GEMINI_API_KEY.</strong> You can still upload a photo,
          add facts, and approve a listing draft — it will use your own photo. Studio images turn on
          automatically once the key is added to the server.
        </div>
      ) : (
        <div className="okbox" style={{ marginBottom: 18 }}>
          Gemini is configured{caps.imageModel ? ` (${caps.imageModel})` : ""} — studio photos will be
          generated from your photo.
        </div>
      )}

      <div className="card">
        <h2>1. Photo</h2>
        <p className="muted small">
          One clear photo on a plain background works best. The agents keep the product exactly as it
          appears here.
        </p>

        <label htmlFor="photo" className="dropzone">
          {preview ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={preview} alt="Selected product" className="dropzone-img" />
          ) : (
            <span className="muted">Click to choose a photo (JPEG, PNG or WebP, up to 15 MB)</span>
          )}
        </label>
        <input
          id="photo"
          type="file"
          accept="image/jpeg,image/png,image/webp,image/avif"
          onChange={(e) => onPickFile(e.target.files?.[0] ?? null)}
          style={{ display: "none" }}
        />
        {file ? (
          <p className="muted small" style={{ marginTop: 8 }}>
            {file.name} · {(file.size / 1024 / 1024).toFixed(1)} MB
          </p>
        ) : null}
      </div>

      <div className="card">
        <h2>2. The facts</h2>
        <p className="muted small">
          Only these facts can appear in your listing. Anything you leave blank is left out — the AI
          will never invent a price, size, or material.
        </p>

        <div className="grid grid-2">
          <div>
            <label htmlFor="title_hint">Working title *</label>
            <input
              id="title_hint"
              required
              placeholder="Blue glazed serving bowl"
              value={form.title_hint}
              onChange={(e) => setForm({ ...form, title_hint: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="category">Category</label>
            <input
              id="category"
              placeholder="Tableware"
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
            />
          </div>
        </div>

        <label htmlFor="materials" style={{ marginTop: 14 }}>
          Materials <span className="muted small">(comma separated)</span>
        </label>
        <input
          id="materials"
          placeholder="Stoneware clay, cobalt glaze"
          value={form.materials}
          onChange={(e) => setForm({ ...form, materials: e.target.value })}
        />

        <label htmlFor="notes" style={{ marginTop: 14 }}>
          Notes for the copywriter
        </label>
        <textarea
          id="notes"
          rows={3}
          placeholder="Made in my Multan studio, food safe, each piece varies slightly."
          value={form.notes}
          onChange={(e) => setForm({ ...form, notes: e.target.value })}
        />

        <div className="grid grid-3" style={{ marginTop: 14 }}>
          <div>
            <label htmlFor="price">Price (PKR)</label>
            <input
              id="price"
              type="number"
              min="0"
              step="1"
              placeholder="4500"
              value={form.price}
              onChange={(e) => setForm({ ...form, price: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="stock">Stock</label>
            <input
              id="stock"
              type="number"
              min="0"
              step="1"
              placeholder="12"
              value={form.stock}
              onChange={(e) => setForm({ ...form, stock: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="weight">Weight (g)</label>
            <input
              id="weight"
              type="number"
              min="1"
              step="1"
              placeholder="850"
              value={form.weight}
              onChange={(e) => setForm({ ...form, weight: e.target.value })}
            />
          </div>
        </div>

        <label htmlFor="sku" style={{ marginTop: 14 }}>
          SKU <span className="muted small">(optional)</span>
        </label>
        <input
          id="sku"
          placeholder="BOWL-BLUE-01"
          value={form.sku}
          onChange={(e) => setForm({ ...form, sku: e.target.value })}
        />
      </div>

      {error ? <div className="err" style={{ marginBottom: 14 }}>{error}</div> : null}
      {progress ? <div className="okbox" style={{ marginBottom: 14 }}>{progress}</div> : null}

      <button type="submit" disabled={disabled}>
        {busy === "idle" ? "Create listing draft" : "Working…"}
      </button>
    </form>
  );
}
