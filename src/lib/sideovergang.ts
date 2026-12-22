import { flushSync } from "react-dom";

/**
 * Animerte sideoverganger med nettleserens View Transitions API.
 *
 * Nettleseren tar et bilde av siden slik den ser ut nå, vi bytter side
 * (synkront, med flushSync), og så animerer nettleseren fra det gamle
 * bildet til den nye siden på skjermkortet. Elementer med samme
 * view-transition-name på begge sider (for eksempel tittelen
 * «Aksjekonkurransen») glir fra der de var til der de havner.
 *
 * Selve bevegelsene står i index.css, under «Sideoverganger». Hvilken
 * overgang som spilles, styres av data-overgang på <html>.
 *
 * Nettlesere uten støtte, og brukere som har slått av animasjoner i
 * systemet, får vanlig sidebytte uten forsinkelse.
 */

type MedOvergang = Document & {
  startViewTransition?: (oppdater: () => void) => { finished: Promise<void> };
};

export const stoetterOvergang = () =>
  typeof document !== "undefined" &&
  !!(document as MedOvergang).startViewTransition &&
  !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * PRØVEVERSJON: tre forslag til overgangen fra «Konkurranse» i menyen,
 * valgt med ?meny=a|b|c i adressen og husket i nettleseren. Fjernes når
 * Max har valgt.
 */
export const menyVariant = (): string => {
  try {
    const fraAdresse = new URLSearchParams(window.location.search).get("meny");
    if (fraAdresse && ["a", "b", "c"].includes(fraAdresse)) {
      localStorage.setItem("meny-variant", fraAdresse);
      return fraAdresse;
    }
    return localStorage.getItem("meny-variant") ?? "a";
  } catch {
    return "a";
  }
};

export const medOvergang = (navn: string, oppdater: () => void, punkt?: { x: number; y: number }) => {
  const doc = document as MedOvergang;
  if (!stoetterOvergang() || !doc.startViewTransition) {
    oppdater();
    return;
  }

  const html = document.documentElement;
  html.dataset.overgang = navn;
  // Punktet det zoomes inn mot, i skjermkoordinater
  if (punkt) {
    html.style.setProperty("--zoom-x", `${Math.round(punkt.x)}px`);
    html.style.setProperty("--zoom-y", `${Math.round(punkt.y)}px`);
  }

  const overgang = doc.startViewTransition(() => {
    flushSync(oppdater);
    // Skiller gammel og ny side i CSS-en: noen navn skal bare gjelde den
    // ene siden (for eksempel menyordet som blir til tittelen)
    html.dataset.fase = "ny";
    // Ny side starter på toppen. RullTilToppen gjør det samme, men da
    // kan det skje etter at nettleseren har tatt bildet av den nye siden.
    window.scrollTo(0, 0);
  });

  overgang.finished.finally(() => {
    delete html.dataset.overgang;
    delete html.dataset.fase;
    html.style.removeProperty("--zoom-x");
    html.style.removeProperty("--zoom-y");
  });
};
