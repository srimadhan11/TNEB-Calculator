# TNEB Electricity Bill Calculator

A offline-capable, browser-based calculator for Tamil Nadu Electricity Board (TNEB) bi-monthly domestic electricity bills.

**Live:** https://srimadhan11.github.io/TNEB-Calculator

---

## Features

**Bill Calculator (Units → Amount)**
Enter the number of units consumed and get a full slab-by-slab breakdown of the bill, showing energy charges, fixed charges, and the total amount.

**Reverse Calculator (Amount → Units)**
Enter a bill amount and find how many units were consumed. Handles edge cases such as amounts that sit on the boundary between slab sets, showing all consistent interpretations with an explanation.

Both calculators are on a single page — no navigation between files, no internet required after the initial page load.

---

## Files

| File | Purpose |
|---|---|
| `index.html` | Single-page UI for both calculators |
| `calc.js` | All calculation logic — slab resolution, forward calc, reverse calc, formatting |
| `style.css` | Stylesheet |
| `slabs.json` | Slab rates and selector rules — edit this to update tariff rates |

---

## Running Locally

Because `calc.js` fetches `slabs.json`, the files must be served over HTTP — opening `index.html` directly as a `file://` URL will fail with a CORS error.

The simplest way is Python's built-in server:

```bash
# Python 3
python3 -m http.server 8000
```

Then open `http://localhost:8000` in your browser.

Any other static file server works just as well (Node's `npx serve`, VS Code Live Server, etc.).

---

## Updating Tariff Rates

All rates live in `slabs.json`. No JavaScript needs to change when rates are revised.

**`selector.rules`** — decides which slab set applies based on total units consumed. Rules are evaluated in array order; the first matching rule wins. The last rule must be a catch-all (`"upTo": null`).

**`slabSets`** — an array of named slab sets. Each set has a `key` (referenced by selector rules), a display `label`, and a `slabs` array.

**Each slab** has:

| Field | Type | Meaning |
|---|---|---|
| `from` | number | First unit in this slab (inclusive) |
| `to` | number \| null | Last unit in this slab (inclusive); `null` means unbounded |
| `rate` | number | Cost per unit (₹) |
| `fixedCharge` | number | Flat fee charged on entering this slab; `0` to disable |

Example — adding a new slab set for consumption above 1500 units:

```json
{
  "key": "above1500",
  "label": "Consumption above 1500 units (bi-monthly)",
  "slabs": [
    { "from":    1, "to":  100, "rate":  0.00, "fixedCharge": 0 },
    { "from":  101, "to": 1500, "rate": 10.50, "fixedCharge": 0 },
    { "from": 1501, "to": null, "rate": 12.00, "fixedCharge": 0 }
  ]
}
```

And add a selector rule before the existing catch-all:

```json
{ "upTo": 1500, "use": "above1500" }
```

The config is validated on load — any structural problem is shown on screen instead of silently producing wrong results.

---

## How the Reverse Calculator Works

Given a bill amount, the calculator tries every slab set and solves for how many units would produce that amount. A result is accepted only when two conditions both hold:

1. The solved unit count maps back to the same slab set via the selector (self-consistency check).
2. The amount is fully accounted for — no unexplained remainder larger than ₹0.01.

If no slab set produces a fully consistent result (e.g. the amount sits exactly on a selector boundary), all best-estimate results are shown with an explanation.
