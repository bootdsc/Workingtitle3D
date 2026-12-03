// generative: what the settings may be (shared by the panel and the worker)
export function problem(p) {
  if (!(p.keep >= 2 && p.keep <= 95)) return 'Keep material is 2 to 95 %.';
  if (!(p.res >= 6 && p.res <= 400)) return 'Physics detail is 6 to 400 cells along the longest side.';
  if (!(p.rounds >= 1 && p.rounds <= 200)) return 'Rounds is 1 to 200.';
  if (!(p.cellMin > 0) || !(p.cellMax >= p.cellMin)) return 'The largest cell must be at least the smallest, and both above 0 mm.';
  if (!(p.tMin > 0) || !(p.tMax >= p.tMin)) return 'The thickest strut must be at least the thinnest, and both above 0 mm.';
  if (!(p.detail > 0)) return 'Surface detail must be above 0 mm.';
  if (!(p.blend >= 0 && p.skin >= 0 && p.pad >= 0)) return 'Blend, skin and pad are 0 mm or more.';
  if (!(p.jitter >= 0 && p.jitter <= 1) || !(p.follow >= 0 && p.follow <= 1) || !(p.core >= 0 && p.core <= 1)) return 'Jitter, Follow load and Solid core are 0 to 1.';
  return null;
}

/** Picked faces by kind: a selection is a list of face lists, each tagged hold or push. */
export function kinds(sel) {
  const groups = sel?.faces || (Array.isArray(sel) ? sel : []);
  return { hold: groups.filter(g => g.tag === 'hold'), push: groups.filter(g => g.tag === 'push') };
}
