/** Runs in the isolated print document after fonts load, before printing or PDF capture. */
export function fitPrintFormulas(): void {
  const bodyWidth = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue("--patent-print-body-width"),
  );
  if (!(bodyWidth > 0)) return;
  const formulas = [...document.querySelectorAll<HTMLElement>(".block-formula, .inline-formula")];
  if (!formulas.length) return;
  const sections = new Map(
    [...document.querySelectorAll<HTMLElement>("body > section[data-print-book]")].flatMap(
      (section) => {
        const width = Number.parseFloat(
          section.style.getPropertyValue("--patent-print-body-width"),
        );
        return width > 0 && Number.isFinite(width)
          ? [[section, { width, original: section.style.width }] as const]
          : [];
      },
    ),
  );
  const originalWidth = document.body.style.width;
  document.body.style.width = `${bodyWidth}px`;
  for (const [section, { width }] of sections) section.style.width = `${width}px`;
  try {
    const adjustments = formulas.flatMap((formula) => {
      const math = formula.querySelector<HTMLElement>(".katex");
      if (!math) return [];
      const section = formula.closest<HTMLElement>("section[data-print-book]");
      const width = (section && sections.get(section)?.width) || bodyWidth;
      const container = formula.classList.contains("block-formula")
        ? formula
        : formula.closest<HTMLElement>("p, h1, h2, h3, li, td, th");
      const style = container ? getComputedStyle(container) : null;
      const available = container
        ? Math.min(
            width,
            container.clientWidth -
              (Number.parseFloat(style?.paddingLeft ?? "") || 0) -
              (Number.parseFloat(style?.paddingRight ?? "") || 0),
          )
        : width;
      let unbreakableWidth = 0;
      const contents = math.querySelector<HTMLElement>(".katex-html");
      for (const base of contents?.children ?? []) {
        if (!base.classList.contains("base")) continue;
        const spanWidth = base.getBoundingClientRect().width;
        unbreakableWidth = formula.classList.contains("block-formula")
          ? unbreakableWidth + spanWidth
          : Math.max(unbreakableWidth, spanWidth);
      }
      return unbreakableWidth > available && available > 0
        ? [{ math, ratio: Math.max(0.001, available - 2) / unbreakableWidth }]
        : [];
    });
    for (const { math, ratio } of adjustments) math.style.zoom = String(ratio);
  } finally {
    for (const [section, { original }] of sections) section.style.width = original;
    document.body.style.width = originalWidth;
  }
}
