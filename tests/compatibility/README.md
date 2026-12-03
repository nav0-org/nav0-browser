# Compatibility tests

Two scripts that drive a real Nav0 build (dev mode, via `electron-forge start`) over
Chromium's remote-debugging protocol. Both need `npm install` to have run, a display or
`xvfb-run` on Linux, and ports 9229 (CDP) and 9230 (Nav0's test control server) free.

## `npm run test:integrity`

Opens a Nav0 tab and checks what a page can observe about the browser:

- the built-ins the ad blocker used to patch (`document.createElement`,
  `HTMLMediaElement.prototype.play`, ...) are native again,
- no ad-blocker globals or `window.google` leak into pages,
- the Google IMA SDK request is answered by the redirect stub.

Built-ins still overridden by the web-content preload (dialogs, `Notification`,
geolocation, Web Share) print as `KNOWN_PENDING` and do not fail the run. Empty
`KNOWN_PENDING` in the script once those are removed, and they become failures.

Run it after any change that injects code into pages. Bot-detection vendors read a
patched built-in as an automation signal, and that is how Nav0 ended up on block pages
at Klook and TripAdvisor.

## `npm run test:compat`

Loads every origin from `tests/compatibility/sites/*.csv` in real Nav0 tabs and writes
`tests/compatibility/results/<timestamp>/report.md` plus a `results.jsonl` with one
record per site. Per site it records the final status, whether a bot-block or challenge
page was served (and by which vendor), requests the ad blocker cancelled on the site's
own domain, elements the cosmetic filter hid that look like content, uncaught page errors
and load time.

```
npm run test:compat -- --smoke                    # offline self-test against local fixture pages
npm run test:compat -- --sample 3                 # 3 sites per category per list
npm run test:compat -- --category shopping --workers 3
npm run test:compat -- --filter tripadvisor
npm run test:compat -- --adblock off               # A/B against the ad blocker
npm run test:compat -- --resume tests/compatibility/results/<timestamp>
```

`--smoke` needs no internet. It serves a handful of local pages (real ad markup next to
content whose class names merely contain "ad", a first-party asset under an ad-like path,
a third-party ad script, a fake challenge interstitial, a blank page, a 404) and checks
that the harness reaches the expected verdict for each. Run it after changing the ad
blocker's selectors or network rules.

The full lists are about 2,600 unique origins and take a few hours with two or three workers. Every
site is appended to `results.jsonl` as it finishes, so a run can be stopped and continued
with `--resume <dir>`, or worked through in chunks with `--resume <dir> --limit 500`. The
report is regenerated from the whole file at the end of each run.

Read the "blocked" column with the network in mind. From a datacenter IP or through a
TLS-terminating proxy, bot-protection vendors block any browser, so a run from such a
network only tells you which sites have protection. Run from a home connection to learn
whether Nav0 specifically is blocked. The first-party-block, cosmetic and page-error
findings are valid from anywhere.

The run uses the dev profile (`Nav0 (Dev)`), so the visited sites end up in that
profile's history and its last tabs are restored on the next dev launch. Before launch it
writes a couple of settings into that profile: popups blocked, and `proxyMode: system`
when `--system-proxy` is given. The previous settings file is restored when the run ends.
