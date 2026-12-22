import { forwardRef, type MouseEvent, type RefObject } from "react";
import { Link, useNavigate, type LinkProps } from "react-router-dom";
import { medOvergang } from "@/lib/sideovergang";

interface Props extends LinkProps {
  to: string;
  /**
   * Navnet på overgangen, se «Sideoverganger» i index.css. Som funksjon
   * velges den i klikkøyeblikket, og den kan også si hvilket element det
   * zoomes mot. null = vanlig sidebytte uten overgang.
   */
  overgang: string | (() => { navn: string; mot?: Element | null } | null);
  /** Elementet det zoomes inn mot. Uten dette zoomes det mot lenken selv. */
  zoomMot?: RefObject<HTMLElement>;
  /**
   * Henter det neste side trenger, i forkant (når musa eller fingeren
   * kommer på lenken). Ved klikk venter vi på det i maks 400 ms, slik at
   * neste side står ferdig tegnet når overgangen tar bildet av den.
   */
  forbered?: () => Promise<unknown>;
  /** false = start overgangen med en gang; forbered brukes da bare til å varme opp. */
  ventPaaForbered?: boolean;
}

/**
 * En vanlig lenke som bytter side med en animert overgang. Ctrl/Cmd-klikk
 * og midtklikk oppfører seg som før (ny fane), uten animasjon.
 */
const OvergangsLenke = forwardRef<HTMLAnchorElement, Props>(({ to, overgang, zoomMot, forbered, ventPaaForbered = true, onClick, ...rest }, ref) => {
  const navigate = useNavigate();

  const klikk = async (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const valg = typeof overgang === "string" ? { navn: overgang } : overgang();
    if (!valg) {
      navigate(to);
      return;
    }
    // Mål punktet før vi venter: lenken kan forsvinne (mobilmenyen lukkes)
    const r = (valg.mot ?? zoomMot?.current ?? e.currentTarget).getBoundingClientRect();
    if (forbered && ventPaaForbered) {
      await Promise.race([forbered().catch(() => undefined), new Promise((r) => setTimeout(r, 400))]);
    }
    if (forbered && !ventPaaForbered) forbered().catch(() => undefined);
    medOvergang(valg.navn, () => navigate(to), { x: r.left + r.width / 2, y: r.top + r.height / 2 });
  };

  const forvarm = () => {
    forbered?.().catch(() => undefined);
  };

  return (
    <Link
      ref={ref}
      to={to}
      onClick={klikk}
      onPointerEnter={forvarm}
      onTouchStart={forvarm}
      onFocus={forvarm}
      {...rest}
    />
  );
});
OvergangsLenke.displayName = "OvergangsLenke";

export default OvergangsLenke;
