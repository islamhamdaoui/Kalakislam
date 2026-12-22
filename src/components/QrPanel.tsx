"use client";

/**
 * QrPanel — shows the invite QR code and the room code.
 *
 * The QR payload is the invite URL. It is generated in the browser with the `qrcode`
 * package (an SVG string), so no image is fetched and nothing is uploaded anywhere.
 */
import { useEffect, useState } from "react";
import QRCode from "qrcode";

interface QrPanelProps {
  url: string;
  code: string;
  size?: number;
}

export function QrPanel({ url, code, size = 208 }: QrPanelProps) {
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    QRCode.toString(url, {
      type: "svg",
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#101828", light: "#ffffff" },
      width: size,
    })
      .then((markup) => {
        if (!cancelled) setSvg(markup);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [url, size]);

  return (
    <div className="flex flex-col items-center gap-3">
      <div
        className="rounded-[1.15rem] border-[1.5px] border-[color:var(--color-paper-200)] bg-white p-3"
        style={{ width: size + 24, height: size + 24 }}
      >
        {svg ? (
          <div
            style={{ width: size, height: size }}
            // The markup comes from the local qrcode library for our own URL.
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        ) : failed ? (
          <div className="flex h-full items-center justify-center text-center text-xs font-bold text-[color:var(--color-ink-700)]">
            تعذّر إنشاء رمز QR
            <br />
            استخدم الرمز: {code}
          </div>
        ) : (
          <div className="skeleton h-full w-full" />
        )}
      </div>
      <p className="muted text-center text-[0.8rem]">وجّه الكاميرا إلى الرمز للانضمام مباشرة</p>
    </div>
  );
}
