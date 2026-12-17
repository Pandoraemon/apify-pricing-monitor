# SaaS Pricing Page Extractor & Change-Diff Monitor (MCP-Ready)

Extract **structured SaaS pricing tiers, entry & top monthly USD prices, billing models (freemium, seat-based, usage-based, enterprise), annual discount percentages, and a deterministic noise-free SHA-256 pricing fingerprint** from any public SaaS pricing page.

Built for **Product Marketing battlecards, RevOps competitive intelligence, Clay enrichment tables, n8n weekly change alerts, and MCP AI Agents**. Zero browser overhead — pure lightweight HTTP extraction for high speed and minimal compute cost.

---

## What This Actor Extracts

* **Tier Matrix**: Normalized plan names (`Free`, `Starter`, `Pro`, `Team`, `Growth`, `Business`, `Enterprise`) + exact pricing page URL.
* **Structured Prices**: Currency, numeric amount, billing interval (`month` / `year` / `usage`), per-seat flag, plus clean `minPaidPriceUsd` and `maxListedPriceUsd` columns for instant sorting.
* **Packaging & GTM Signals**: `hasFreeTier`, `hasEnterpriseTier`, `hasFreeTrial`, `annualDiscountText` (e.g., `"Save 20%"`), and `pricingModels[]` (`freemium`, `seat_based`, `usage_based`, `tiered_subscription`, `custom_enterprise`).
* **Noise-Free Change Detection (`pricingFingerprint` & `pricingChanged`)**: Pass `previousFingerprints` from your last n8n/scheduled run to detect genuine pricing or tier shifts without false alerts from dynamic banner copy or cookies.

---

## Transparent Pay-Per-Event Pricing

* **`pricing-checked` (`$0.025` base price with Store Discounts for Starter / Scale / Business plans)**
* **Fair Billing**: Invalid inputs, private IPs, unreachable pages, or pages with no detectable public pricing are **never charged**.

---

## Using With AI Agents (Apify MCP) & n8n

* **Claude / Cursor MCP prompt:** *"Compare the pricing tiers, entry paid monthly price, and free-tier availability of `linear.app`, `supabase.com`, `vercel.com`, and `apify.com`."*
* **n8n Weekly Battlecard Alert:** Import `templates/n8n-pricing-alert.json` to track competitor pricing changes every Monday morning and post Slack alerts when `pricingChanged === true`.
