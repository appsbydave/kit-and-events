"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

interface Detector { detect(src: CanvasImageSource): Promise<{ rawValue: string }[]> }
declare global { interface Window { BarcodeDetector?: new (o?: { formats: string[] }) => Detector } }

/** Uses the phone/tablet camera where the browser supports barcode detection; otherwise type or use a scanner. */
export function CameraScan({ at }: { at: string | null }) {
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
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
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
            router.push(`/scan?c=${encodeURIComponent(value)}${at ? `&at=${at}` : ""}`);
          }
          await new Promise((r) => setTimeout(r, 250));
        }
      } catch {
        setMsg("Couldn't open the camera. Allow camera access, or type the code instead.");
        setOn(false);
      }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [on, at, router]);

  if (!supported) return <p className="text-xs text-muted">Camera scanning isn&apos;t available in this browser. Use a handheld scanner, type the code, or open the label with your phone&apos;s camera app.</p>;
  return (
    <div className="grid gap-2">
      <button type="button" className="btn btn-secondary" onClick={() => setOn(!on)}>{on ? "Stop camera" : "Scan with camera"}</button>
      {on && <video ref={video} className="w-full max-w-sm rounded border border-line" muted playsInline />}
      {msg && <p role="status" className="text-sm text-bad">{msg}</p>}
    </div>
  );
}
