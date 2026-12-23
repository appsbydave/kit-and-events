"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

interface Detector { detect(src: CanvasImageSource): Promise<{ rawValue: string }[]> }
declare global { interface Window { BarcodeDetector?: new (o?: { formats: string[] }) => Detector } }

/** Say why the camera didn't open, so people know what to change. */
function cameraError(e: unknown) {
  const name = e instanceof DOMException || e instanceof Error ? e.name : "";
  console.warn("[scan] camera failed:", name, e instanceof Error ? e.message : String(e));
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return "This browser won't share the camera with this page. Type the code instead, or open the label with your phone's camera app.";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Camera access is blocked for this site. Tap the icon to the left of the web address, choose Permissions (or Site settings), set Camera to Allow, then try again. If that's already allowed, check the browser itself is allowed to use the camera in your phone's settings.";
    case "NotReadableError":
    case "AbortError":
      return "The camera is being used by another app. Close it and try again.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "No camera was found on this device. Type the code instead.";
    default:
      return `Couldn't open the camera${name ? ` (${name})` : ""}. Type the code instead, or open the label with your phone's camera app.`;
  }
}

/** Uses the phone/tablet camera where the browser supports barcode detection; otherwise type or use a scanner. */
export function CameraScan({ at = null, onCode, label = "Scan with camera" }: { at?: string | null; onCode?: (code: string) => void; label?: string }) {
  const router = useRouter();
  const video = useRef<HTMLVideoElement>(null);
  const [on, setOn] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const supported = useSyncExternalStore(() => () => {}, () => !!window.BarcodeDetector, () => false);

  useEffect(() => {
    if (!on || !window.BarcodeDetector) return;
    let stream: MediaStream | null = null;
    let stop = false;
    const detector = new window.BarcodeDetector({ formats: ["qr_code", "code_128", "code_39", "ean_13"] });
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } })
          .catch((e) => { if (e?.name === "OverconstrainedError") return navigator.mediaDevices.getUserMedia({ video: true }); throw e; });
        if (!video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        let last = "";
        while (!stop) {
          const found = await detector.detect(video.current).catch(() => []);
          const value = found[0]?.rawValue;
          if (value && value !== last) { // ignore the same code held in front of the camera
            last = value;
            if (navigator.vibrate) navigator.vibrate(60);
            if (onCode) onCode(value);
            else router.push(`/scan?c=${encodeURIComponent(value)}${at ? `&at=${at}` : ""}`);
          }
          await new Promise((r) => setTimeout(r, 250));
        }
      } catch (e) {
        setMsg(cameraError(e));
        setOn(false);
      }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [on, at, router, onCode]);

  if (!supported) return <p className="text-xs text-muted">Camera scanning isn&apos;t available in this browser. Use a handheld scanner, type the code, or open the label with your phone&apos;s camera app.</p>;
  return (
    <div className="grid gap-2">
      <button type="button" className="btn btn-secondary" onClick={() => setOn(!on)}>{on ? "Stop camera" : label}</button>
      {on && <video ref={video} className="w-full max-w-sm rounded border border-line" muted playsInline />}
      {msg && <p role="status" className="text-sm text-bad">{msg}</p>}
    </div>
  );
}
