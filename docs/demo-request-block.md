# Demo Request Block

`component_demoRequestBlock` is the three-step demo request form that sits in front of
the sales calendar. It replaces the pattern of pasting a HubSpot meetings embed into a
hero, which put a calendar link on the marketing site for anyone to book. With this
block, a visitor answers a few questions first, and only a candidate who qualifies sees
the calendar. Everyone else is sent to the product tour.

## What the block does

1. **Step 1, the race:** city, state, office (a dropdown with a free-text "Something
   else").
2. **Step 2, goals and stage:** what they want help with (multi-select) and where the
   campaign is today.
3. **Step 3, contact:** name, email, mobile, and an SMS consent checkbox.
4. On submit the block POSTs the answers to the same-origin route
   `/api/demo-request` ([src/app/api/demo-request/route.ts](../src/app/api/demo-request/route.ts)),
   which forwards them to the qualifier service, and shows a short "checking" state.
5. **Pass:** the HubSpot meetings calendar renders inline (through `EmbedHtml`, so the
   usual host allowlist applies) with a fallback link.
6. **Tour:** a product tour card with a countdown, then a redirect to `/product-tour`.

The block never receives the calendar URL unless the API says pass, so the URL is not
in the page source.

## The qualifier API

The decision is made by a small service that marketing owns, outside this repo:

- **Endpoint:** fixed in the proxy route as
  `https://demo-qualifier-production.up.railway.app/qualify` (Railway project
  `demo-qualifier`), overridable only through the `DEMO_QUALIFIER_URL` environment
  variable. It is deliberately not a Sanity field: the form posts PII, and a content
  field would let any Studio account redirect it. Source and env reference live in the
  Growth team's `demo-qualifier/service` folder (Jack Nagel).
- **What it does:** estimates the town's population (Census, with a model fallback),
  normalizes a free-text office onto a fixed taxonomy, applies hard gates (population
  floor, office type, at least one qualifying goal, campaign stage), writes the contact
  to HubSpot, and returns `{ outcome: 'pass', calendar_url }` or
  `{ outcome: 'tour', redirect_url, redirect_seconds }`.
- **Rules and thresholds** are environment variables on that service, not code here. To
  change who qualifies, change them there.
- **Origins:** the browser only ever calls the same-origin proxy, so local dev and
  Vercel previews work without any CORS setup. The service itself still restricts
  cross-origin callers to `goodparty.org`, `localhost:3009`, and `*.vercel.app`.

If the API is unreachable the block returns the visitor to the contact step with a
generic error and nothing is lost on the visitor's side, but no contact is written.

## Fields

| Field                    | Purpose                                                      |
| ------------------------ | ------------------------------------------------------------ |
| Heading, Body            | Left-column copy                                             |
| Talking Points           | Numbered list of what the demo covers                        |
| Background Variant       | `cream` (default) or `midnight`                              |
| Mode                     | `qualify` (default), `callRequest` or `talkToExpert`; see Modes below |

## Modes

`field_mode` picks which form the block shows and which service it submits to. Content
can only choose between these fixed values; the service addresses are fixed in the
route, with optional server environment overrides, for the same PII reason as above. No
environment variable needs to be set for any mode.

- **`qualify`** (default): the three-step form above, posted to `DEMO_QUALIFIER_URL`
  (or the built-in default). Passing candidates see the calendar, everyone else the tour.
- **`callRequest`:** one step (name, email, phone, office, city, state, campaign stage),
  sent with `mode: 'call_request'` to the same demo qualifier. Everyone gets a "we will
  call you" confirmation.
- **`talkToExpert`:** one short step: first and last name, email, mobile number, the
  SMS consent checkbox, and an optional single-choice question, "What's the biggest
  question or concern about your race?", sent as `race_concern`. It matches HubSpot
  form `b8429979`. No city, office, goals or stage are asked or sent, and everyone who
  submits sees the calendar. The block sends `variant: 'talkToExpert'`; the proxy routes
  that to `https://talk-to-an-expert-production.up.railway.app/qualify` (Railway project
  `talk-to-an-expert`), or to `TALK_TO_EXPERT_QUALIFIER_URL` if that is set, and strips
  `variant` before forwarding. It never falls back to the demo qualifier, which would
  file the lead under the wrong HubSpot form.

## Analytics

Events go to both Amplitude (`trackEvent`) and Segment (`trackSegmentEvent`) with
`page_path`: `Demo Request Viewed` (`mode`), `Demo Request Step Completed` (`step`),
`Demo Request Submitted` (`mode`, plus `stage` and `office` except in `talkToExpert`),
`Demo Request Qualified` (`mode`, `outcome`), `Demo Request Tour Redirected` (`mode`). Score the page on downstream speed to Pro and CAS
handoffs, not on submissions.

## Where it is used

Intended for `/new-demo` (and later `/get-a-demo`). It renders on `/all` for
verification like every block.
