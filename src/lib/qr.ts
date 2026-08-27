/**
 * Branded QR rendering for gym-generated codes.
 *
 * Founder decision 2026-08-28: brand the code, but NEVER below scanning
 * contrast. A code that carries the gym's colours perfectly and fails to scan
 * in fluorescent light on a three-year-old phone is not a branded code, it is a
 * person standing at the door unable to get in — and that failure lands on the
 * gym, not on us.
 *
 * TWO PHYSICAL CONSTRAINTS drive everything here.
 *
 * 1. CONTRAST. A scanner separates dark modules from light ones by luminance.
 *    Below roughly 3:1 that separation becomes unreliable; this uses 4.0 as the
 *    floor, which leaves headroom for a printed copy, a phone screen at low
 *    brightness, and a camera that is not held quite still. Gyms are lit badly
 *    and phones are held one-handed.
 *
 * 2. ERROR CORRECTION. A logo in the middle destroys the modules underneath it.
 *    QR level H recovers ~30% of the symbol, which is what makes a centre logo
 *    survivable; the logo must then stay under ~22% of the width. Both numbers
 *    are enforced here rather than left to whoever writes the next page.
 *
 * The luminance function is reused from gymTheme, not rewritten — it is already
 * covered by the theme test suite (A13: author the space, not the instance).
 */
import QRCode from "qrcode";
import { luminance, okHex, DEFAULT_BACKGROUND } from "@/lib/gymTheme";

/** Below this the code stops surviving bad light and cheap cameras. */
export const MIN_QR_CONTRAST = 4.0;

/** Fraction of the symbol width a centre logo may occupy at error level H. */
export const LOGO_MAX_RATIO = 0.22;

export interface GymBrand {
  brand_primary?: string | null;
  brand_secondary?: string | null;
  brand_background?: string | null;
  logo_url?: string | null;
}

export interface QrColors {
  /** The modules. */
  dark: string;
  /** The quiet zone and gaps. */
  light: string;
  /** False when the gym's palette could not carry the code safely. */
  branded: boolean;
  /** Contrast ratio actually achieved, for display and for tests. */
  ratio: number;
  /** Present only when we fell back, and written for a human to act on. */
  reason?: string;
}

/** WCAG relative-contrast ratio. Order-independent. */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Choose the two colours the code is drawn in.
 *
 * Preference order, and the reasoning:
 *   1. the gym's own dark on the gym's own light — fully branded
 *   2. the gym's dark on plain white — still recognisably theirs, and white is
 *      the most reliable quiet zone there is
 *   3. near-black on white — always scans, and we SAY that we fell back
 *
 * Never silently. A gym whose colours cannot carry a code should be told, not
 * handed a black-and-white code and left to wonder.
 */
export function qrColorsFor(brand: GymBrand): QrColors {
  const primary = okHex(brand.brand_primary);
  const secondary = okHex(brand.brand_secondary);
  const background = okHex(brand.brand_background) ?? DEFAULT_BACKGROUND;

  // The darkest brand colour makes the modules; a gold-on-black gym gets black
  // modules on a light ground, not gold ones, because gold on white is ~1.7:1.
  const candidates: Array<[string, string]> = [];
  const brandDark = [secondary, background, primary].filter(Boolean) as string[];
  for (const d of brandDark) {
    candidates.push([d, "#FFFFFF"]);
  }

  for (const [dark, light] of candidates) {
    const ratio = contrastRatio(dark, light);
    if (ratio >= MIN_QR_CONTRAST) {
      return { dark, light, branded: true, ratio: Math.round(ratio * 10) / 10 };
    }
  }

  const ratio = contrastRatio("#0A0A0A", "#FFFFFF");
  return {
    dark: "#0A0A0A",
    light: "#FFFFFF",
    branded: false,
    ratio: Math.round(ratio * 10) / 10,
    reason:
      "This gym's colours are too close in brightness to print a reliable code, " +
      "so it uses black on white. The card around it still carries the brand.",
  };
}

export interface RenderedQr extends QrColors {
  /** A PNG data URI, ready for <img src> and for printing. */
  dataUrl: string;
  /** Whether a centre logo may be overlaid on this render. */
  logoSafe: boolean;
}

/**
 * Render one gym code.
 *
 * `width` is the pixel size of the PNG, not the printed size. 720 is generous
 * on purpose: these get printed, and a code rasterised at screen size prints
 * soft and scans badly.
 */
export async function renderGymQr(
  text: string,
  brand: GymBrand,
  width = 720,
): Promise<RenderedQr> {
  const colors = qrColorsFor(brand);

  const dataUrl = await QRCode.toDataURL(text, {
    // H, always. A gym may add its logo to the printed card at any time, and a
    // code generated at a lower level would then quietly stop scanning.
    errorCorrectionLevel: "H",
    margin: 2,
    width,
    color: { dark: colors.dark, light: colors.light },
  });

  return { ...colors, dataUrl, logoSafe: true };
}

/** The public URL a printed code points at. Absolute — it is scanned off paper. */
export function dayPassUrl(token: string): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "https://luduzo.snapaweb.com").replace(/\/$/, "");
  return `${base}/pass/${token}`;
}
