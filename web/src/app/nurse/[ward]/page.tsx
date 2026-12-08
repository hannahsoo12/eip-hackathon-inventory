"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ConnectionBar, DemoFooter, SimTag, TopBar } from "@/components/ui";
import { NetworkError } from "@/lib/api";
import { deviceId, fmtTime, uid } from "@/lib/derive";
import { useStore } from "@/lib/store";
import type { VisionResult } from "@/lib/types";

type Step = "choose" | "counting" | "review" | "manual";

/** Shrink a phone photo to ~1280 px JPEG before sending: faster over mobile data, plenty for counting. */
async function shrink(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return await new Promise((res) => canvas.toBlob((b) => res(b ?? file), "image/jpeg", 0.85));
  } catch {
    return file;
  }
}

// N2 · Capture  +  N3 · Check the AI count
export default function NurseCount() {
  const wardId = decodeURIComponent(String(useParams().ward));
  const router = useRouter();
  const { wards, online, visionCount, submitCount, now } = useStore();
  const ward = wards.find((w) => w.id === wardId);

  const [step, setStep] = useState<Step>("choose");
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [ai, setAi] = useState<VisionResult | null>(null);
  const [qty, setQty] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const cameraRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => void (photoUrl && URL.revokeObjectURL(photoUrl)), [photoUrl]);

  async function onPhoto(file: File | undefined) {
    if (!file) return;
    setError(null);
    setAi(null);
    setPhotoUrl(URL.createObjectURL(file));
    setStep("counting");
    try {
      const result = await visionCount(wardId, await shrink(file));
      setAi(result);
      setQty(result.count);
      setStep("review");
    } catch (e) {
      setError(
        e instanceof NetworkError
          ? "No signal, so the AI can't count this photo right now. Type the count instead; it will be saved on the phone and sent when the signal returns."
          : `The AI count failed (${e instanceof Error ? e.message : "unknown error"}). Type the count instead, or retake the photo.`,
      );
      setQty(ward?.onHand ?? 0);
      setStep("manual");
    }
  }

  function startManual() {
    setError(null);
    setAi(null);
    setPhotoUrl(null);
    setQty(ward?.onHand ?? 0);
    setStep("manual");
  }

  async function save() {
    setSaving(true);
    const { queued } = await submitCount({
      id: uid(),
      wardId,
      qty,
      source: ai ? "ai" : "manual",
      aiCount: ai?.count ?? null,
      ts: now(),
      deviceId: deviceId(),
    });
    router.push(`/nurse/${encodeURIComponent(wardId)}/status?saved=${queued ? "queued" : "sent"}`);
  }

  const corrected = ai && qty !== ai.count;
  const isMock = ai?.model === "mock";

  return (
    <>
      <ConnectionBar />
      <main className="page">
        <TopBar
          tag="Nurse · Snap the shelf"
          title={ward?.name ?? wardId}
          sub={ward ? `IV drip sets · record says ${ward.onHand} · counted ${fmtTime(ward.lastCountedAt)}` : undefined}
          back={step === "choose" ? "/nurse" : undefined}
        />

        <input ref={cameraRef} className="sr-only" type="file" accept="image/*" capture="environment" onChange={(e) => onPhoto(e.target.files?.[0])} />
        <input ref={uploadRef} className="sr-only" type="file" accept="image/*" onChange={(e) => onPhoto(e.target.files?.[0])} />

        {step === "choose" && (
          <>
            <button type="button" className="btn btn-primary btn-xl" onClick={() => cameraRef.current?.click()}>
              📷 Take shelf photo
            </button>
            <button type="button" className="btn btn-secondary btn-xl" onClick={() => uploadRef.current?.click()}>
              Upload a photo
            </button>
            <button type="button" className="btn btn-secondary btn-xl" onClick={startManual}>
              Type the count
            </button>
            {!online && (
              <div className="notice notice-dark">No signal: AI counting needs a connection. You can still type the count; it is saved on the phone.</div>
            )}
          </>
        )}

        {photoUrl && (step === "counting" || step === "review") && (
          <div className="photo">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photoUrl} alt={`Shelf photo, ${ward?.name ?? wardId}`} />
            <div className="overlay">
              <span className="chip">{step === "counting" ? "Counting…" : `AI counted ${ai?.count}`}</span>
            </div>
          </div>
        )}

        {step === "counting" && (
          <div className="card row" aria-live="polite">
            <span className="spinner" style={{ color: "var(--brand)" }} aria-hidden />
            <span style={{ fontWeight: 650 }}>AI is counting the drip sets…</span>
          </div>
        )}

        {(step === "review" || step === "manual") && (
          <section className="card" aria-label="Count">
            {step === "review" && ai && (
              <div className="row between" style={{ flexWrap: "wrap" }}>
                <div>
                  <div className="muted">AI count</div>
                  <div className="big-num">{ai.count}</div>
                </div>
                <div style={{ textAlign: "right" }}>
                  {isMock ? <SimTag>Simulated AI (mock)</SimTag> : <span className="pill pill-neutral">Claude Haiku</span>}
                  <div className="muted" style={{ marginTop: 6 }}>{Math.round(ai.confidence * 100)}% sure</div>
                </div>
              </div>
            )}
            {error && <div className="notice notice-exp">{error}</div>}

            <label htmlFor="qty" style={{ fontWeight: 700 }}>
              {step === "review" ? "Is this right? Correct it if not:" : "How many sets are on the shelf?"}
            </label>
            <div className="stepper">
              <button type="button" aria-label="One fewer" onClick={() => setQty((q) => Math.max(0, q - 1))}>−</button>
              <input
                id="qty"
                inputMode="numeric"
                pattern="[0-9]*"
                value={qty}
                onChange={(e) => setQty(Math.max(0, parseInt(e.target.value.replace(/\D/g, "") || "0", 10)))}
              />
              <button type="button" aria-label="One more" onClick={() => setQty((q) => q + 1)}>+</button>
            </div>
            {corrected && <div className="muted">Corrected from the AI's {ai!.count}. Your number is the one saved.</div>}
          </section>
        )}

        {(step === "review" || step === "manual") && (
          <>
            <button type="button" className="btn btn-primary btn-xl" disabled={saving} onClick={save}>
              {saving ? "Saving…" : `Confirm ${qty} sets`}
            </button>
            <button type="button" className="btn btn-secondary btn-block" onClick={() => setStep("choose")}>
              {step === "review" ? "Retake photo" : "Back"}
            </button>
            {!online && <p className="muted" style={{ textAlign: "center", margin: 0 }}>No signal: the count is saved on this phone and sent when the signal returns.</p>}
          </>
        )}
      </main>
      <DemoFooter />
    </>
  );
}
