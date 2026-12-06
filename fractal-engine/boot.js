// The first module the page runs (DESIGN.md "Progressive load"): it marks the boot and takes over the growth
// (ui/grow.js) that index.html's inline script started on the view the link asks for, before app.js and its
// ~45 modules have loaded. app.js later asks for the same view by its own reading of the link; when they
// agree the growth carries on, when they do not (a link that does not parse, say) it starts over on app.js's.

import { mark } from './ui/boot.js';
import { grow } from './ui/grow.js';
import { linkJob } from './ui/link.js';

mark('boot');

// index.html has started the worker on the link's view already; this takes it over (or, where the inline
// start failed, starts it now on the same view)
try {
  grow.start();
  if (!grow.active) grow.want(linkJob({ hash: location.hash, search: location.search, h: innerHeight, dpr: devicePixelRatio }));
} catch (e) { console.warn('grow:', e.message); }
