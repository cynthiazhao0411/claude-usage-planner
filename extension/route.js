"use strict";
// Where in claude.ai are we? claude.ai uses BOTH path routes (/settings/usage) and hash routes (/new#settings/usage), so every check looks at
// pathname AND hash. `usage` is true only on the real usage page; a normal page such as /new is never a usage page.
(function (root) {
  const USAGE = /(?:^|\/)(?:usage|limits?)(?:[\/?]|$)|用量/i;
  function route(pathname, hash) {
    pathname = pathname || "/"; hash = hash || "";
    const h = hash.replace(/^#!?\/?/, "");                               // "#settings/usage", "#/settings/usage", "#!/settings/usage"
    const pathSettings = /^\/settings(?:\/|$)/.test(pathname), hashSettings = /^settings(?:[\/?]|$)/i.test(h);
    const pathSub = pathSettings ? pathname.replace(/^\/settings\/?/, "") : "", hashSub = hashSettings ? h.replace(/^settings\/?/i, "") : "";
    return {
      pathname, hash,
      settings: pathSettings || hashSettings,
      usage: (pathSettings && USAGE.test(pathSub)) || (hashSettings && USAGE.test(hashSub)),
      via: pathSettings ? "pathname" : hashSettings ? "hash" : "none",
    };
  }
  root.CUP_route = route;
  if (typeof module !== "undefined") module.exports = route;
})(typeof window !== "undefined" ? window : globalThis);
