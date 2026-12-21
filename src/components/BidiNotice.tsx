import { useState } from "react";
import Notice from "@/components/Notice";

const BIDI_CONTROL = /[\u202A-\u202E\u2066-\u2069]/;

// Warns when the text holds a bidirectional control character (Trojan Source); a dismissal holds for that text only.
export default function BidiNotice({ text }: { text: string }) {
  const [dismissedText, setDismissedText] = useState<string | null>(null);
  if (dismissedText === text || !BIDI_CONTROL.test(text)) return null;
  return (
    <Notice tone="warning" onDismiss={() => setDismissedText(text)}>
      This file contains bidirectional control characters. The code can look different from what it does.
    </Notice>
  );
}
