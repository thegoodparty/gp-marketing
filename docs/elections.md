# Elections and candidate pages

This is the hardest, most bug-prone surface in gp-marketing. Read this before
touching anything under `src/app/elections/**`, `src/app/candidate/**`, or the
`src/lib/election*` files. It marks clearly what an agent can safely change and what
must be escalated to an engineer.

If you are the human driver reading a report from the agent: the short version is
that layout, copy, wording, and formatting bugs on these pages are fixable here, but
"this candidate's profile is wrong" or "my page says I am unclaimed" is almost never
a bug in this website. That is a data problem in other systems and needs an engineer
or support, not a code change here. The agent should tell you which kind it is.

## What these pages are

These are SEO-driven programmatic pages. There is one page per state, county, city,
elected office (position), and candidate across the country, generated automatically
from data rather than hand-authored. The page content is built by taking live data
from our APIs and merging it onto a Sanity CMS template (the blocks and token-driven
copy that marketing controls). No one creates these pages one at a time. They exist
because the data and a template exist.

## Data sources and fetching

gp-api (`GP_API_BASE_URL`, default `https://gp-api.goodparty.org`) feeds these
pages, read through `src/lib/electionsApi.ts`. Election data (races, positions,
places, candidacies, officeholders, persons and districts) comes from
`/v1/elections/*`; claimed campaigns come from `/v1/public-campaigns` through
`findCampaignByRace`, and person profiles from `/v1/public-person-profiles`.

The election endpoints used to be a separate service called election-api, and older
notes, tickets and handoff docs still use that name. They now live inside gp-api, in
`packages/gp-api/src/electionDb/` in the `thegoodparty/omni` repo, and read their own
election database. There are no public API docs and this checkout has no token, so to
learn what an endpoint accepts, read its `*.schema.ts` (the Zod query rules) and
`*.service.ts` (the query) there, for example
`gh api repos/thegoodparty/omni/contents/packages/gp-api/src/electionDb/places/places.schema.ts --jq .content | base64 -d`.

gp-api pages every election list and answers only the first 1,000 rows of an
unpaged read, without saying so. `fetchElectionList` in `electionsApi.ts` and
`fetchElectionPages` in `src/lib/sitemap-entries.ts` walk lists in pages of 5,000.
Any new list read must go through one of them.

All reads go through `fetchJson`, which retries twice with a 500ms times attempt
backoff, returns `null` on 404 or any non-500 error, and caches most responses with
`{ next: { revalidate: 3600 } }` (one hour). Pages themselves also set
`revalidate = 3600`.

A 429, or a 503 with `Retry-After`, is not retried. That is how gp-api
sheds machine reads when its election-database budget is full, and re-asking
within 1.5 seconds triples the load it just refused (2026-12-01, ENG-11826). The
read returns `null` and the render goes without it.

### What a cold render costs, and the rules that keep it parallel

Every programmatic page is ISR: the first visitor in an hour pays for a full render
(`x-vercel-cache: MISS`), everyone after them gets the stored page in about 150 ms
(`HIT`, or `STALE` with a background refresh once the hour is up). Two things make cold
renders more common than the hour suggests. There are about 20,000 city pages, so most
arrivals from the location search land on one nobody has opened lately. And Vercel's
page cache is per deployment: every production release starts with every programmatic
page cold (only the 51 state pages are prebuilt). The Data Cache that holds the
election endpoint reads does persist across deployments, which is why a cold page right
after a release is still faster than a true cold one.

A cold render is a fan-out of a few dozen to about a hundred election endpoint requests, so
its time is set by the longest chain of dependent requests, not by the total. Measured
2026-10-09 on production: cold city pages 1.6 to 3.2 s to first byte, cold county pages
2.3 to 2.8 s, cold position pages 1.3 to 2.2 s, cold profiles 0.8 to 1.3 s. The
longest chain on a location page is the featured-people block (`getFeaturedPeople`):
places, then a date refresh per tier, then up to `FEATURED_RACE_BUDGET` candidacy
reads six at a time, then persons, then the published-profile list, then product
photos. On a county page the date refresh is the other big step, because a county
lists tens of offices whose place-feed date has passed. The rules below exist so
that chain overlaps the route's own work instead of following it:

- **Start the featured people first.** A location route calls `startFeaturedPeople`
  as soon as it knows the page will render (after its 404 and redirect decisions,
  never before), and hands what it returns to `renderElectionsIndexPage`. The helper
  also preloads the page's Sanity template. It returns a settled result, never a
  rejecting promise, so the route can hold it across its own awaits; the renderer
  throws any failure where it joins, which is where the fetch used to run.
- **Own dates and overlapping offices run side by side.** `resolvePlaceRaceElectionDates`
  for the page's own races and `buildOverlappingOfficeItems` for the places above it do
  not depend on each other, so the routes `Promise.all` them.
- **A loader that needs only an id already in hand starts before the next await.** On a
  profile, nearby officials need only the office's geo id (known once the person
  loads) and other candidates only the position id (known once the candidacy loads),
  so `loadPersonProfile` starts each the moment its input exists and joins them at
  the end. The removal set starts first of all and is awaited inside the card loaders.
- **Read a place through `getElectionsPagePlace`.** One column set means one cached
  entry, so the state and county rows the overlapping-offices read needs are the same
  entries the featured-people block reads, not a second request in a narrower shape.
- **Preload the template on non-location programmatic routes.** `preloadElectionTemplate`
  starts the two Sanity reads under the data chain instead of after it (the profile
  route does this; location routes get it through `startFeaturedPeople`).
- **A promise started early must not reject while nothing is listening.** A rejection
  that lands before the join is an unhandled rejection and takes the whole render down.
  Across a route, hand out a settled result (`Promise.allSettled`) as `startFeaturedPeople`
  does and rethrow at the join. Inside a loader, `void promise.catch(() => undefined)`
  right after creating one marks it handled, and the later await still sees the failure.
  Every read in these chains also folds failures into null or an empty list, but do not
  rely on that alone.
- **`<Suspense>` does not help a cold ISR render.** The first visitor receives the stored
  page after the whole render finishes, so streaming the carousel later would not move
  first byte. On these pages the featured-people fetch also feeds the hero's independent
  count and the offices list's pledged counts and order, so it is on the critical path
  by design.

Raising the candidacy concurrency above six, trimming `FEATURED_RACE_BUDGET`, or a
place-scoped candidacies endpoint in gp-api would each shorten the chain
further; the first two change what the page shows or how hard it hits the election
endpoints (the 2026-10-05 outage was CPU on what was then election-api), so they are
decisions, not cleanups.

**`/v1/races` is general-elections-only unless you say otherwise.** The endpoint coerces
an absent `isPrimary` to `false` instead of leaving it unset, so an unfiltered slug lookup
never sees a primary row. Offices that exist in the feed only as a primary (Minnesota's
county auditor, treasurer and recorder seats, New York's county court judge) came back
empty, and their position pages 404'd while the county index page and the "View Position"
link on each officeholder's `/people` profile kept listing them. That was 25 of the 26 dead
position-page URLs in the 2026-09-18 crawl. `getRaceBySlug` therefore retries once with
`isPrimary: true` when the first lookup finds nothing, which costs a second request only on
the path that would otherwise render a 404. A caller that passes `isPrimary` itself is never
second-guessed. The fix
belongs upstream in gp-api's `raceFilterSchema` (`packages/gp-api/src/electionDb/races/races.schema.ts`
in omni), where the `z.preprocess` around `isPrimary`/`isRunoff` turns `undefined` into
`false` (still true on 2026-10-27); until that lands, keep the retry.

A slug can also name many race rows. Every California Assembly district is
`ca/state-representative`, in every election year, and `/v1/races` folds the rows into one
answer picked by id, which put a 2022 race on a page whose candidates were running in 2026.
`getRaceBySlug` therefore asks for a race with an election date from today first. When there is
none it does not trust the unfiltered read to be the last race: the API keeps the lowest-id row
per slug, usually the oldest cycle, which put "Last election November 8, 2022" on governor and
sheriff pages the week after Nov 3, 2026. It reads the last 1, 2 and 4 years in parallel and takes
the narrowest window that has a race, and only then the unfiltered read. The location pages lean on the same lookup: the place feed carries
one row per office dated by the last race it knew, so `resolvePlaceRaceElectionDates` refreshes
every row whose date has passed, general or primary (Los Angeles's mayor, council and city
attorney all read November 2022 while their position pages said November 2026; Emily,
2026-10-07). One position page per office slug, all districts together, is
intentional (Emily, 2026-10-06); this only makes that page describe the current cycle.

## Domain vocabulary the agent needs

### MTFCC codes

MTFCC codes are US Census geographic-entity codes. The election data tags every place with
one, and the code decides how the place is treated. The constants live in
`electionsApi.ts`:

- `COUNTY_MTFCC = 'G4020'` for counties and county-equivalents (including DC).
- `CITY_MTFCC = 'G4110'` for incorporated cities.
- `TOWN_MTFCC = 'G4040'` for towns. This matters for New England and especially Maine,
  where town governance is real and towns behave like the primary local unit.
- `DISTRICT_MTFCCS = ['G5400','G5410','G5420']` for school districts (elementary,
  secondary, unified). `isDistrictMtfcc` matches any code starting with `G54`.

Helpers: `isCityOrTownMtfcc` (city or town), `isDistrictMtfcc`, and the defensive
`isStateIndexDistrictPlace`. The last one exists because some API payloads (notably
Maine) attach `G54xx` codes to municipality-like slugs, so it re-checks slug depth,
the county-equivalent tail, and district keywords before trusting the code.

#### Census "X city" twins fold into their city

The Census describes many cities twice: the incorporated place ("Beatrice", G4110) and a
county subdivision covering the same ground ("Beatrice city", G4040, FUNCSTAT F, a filler
unit with no government). election-api loads both and hangs some of the city's offices on
the twin, so the city used to appear twice (`ne/gage-county/beatrice` and
`.../beatrice-city`). `pairCensusCityTwins` finds these pairs: a G4040 twin in the same state and
county, whose last slug segment is the city's plus `-city` and whose name is the city's plus
" city". The twin's slug carries the county (`ne/gage-county/beatrice-city`) while the city's
does not (`ne/beatrice`), and MA and MI capitalize the descriptor ("Palmer Town City"). A merged twin's
page 308s to its city, the city page lists the twin's offices, and the county list and
sitemap drop the twin. The twin's position pages keep their URLs, because two different
offices can share a position slug. A twin holding a township office (`hasTownshipRace`) is
left alone: those offices belong to a township election-api failed to match, which is a
data ticket, not a merge. In Nov 2026 this was 174 pairs, 27 of them left alone.

Connecticut has a second kind of twin: a consolidated city and its town ("Bridgeport",
`ct/bridgeport`, and "Bridgeport Town", `ct/fairfield-county/bridgeport-town`).
`pairCensusTownTwins` pairs only the cities in `knownCountySlugForCity` with the town of their
name in their county, and the town folds only when it holds nothing but its town clerk
(`holdsOnlyTownClerk`). In Nov 2026 that was Bridgeport and Waterbury. Derby's and Naugatuck's
town rows hold the city government while their city rows hold only the registrar, so they stay
apart, and Groton is two real governments.

#### Numbered county election districts are not towns

In Mississippi (supervisors districts), Tennessee (civil districts), Virginia (magisterial
districts) and a few Louisiana parishes, the Census county subdivisions are named "District 1",
"District 2" and so on. election-api files them as towns under their county
(`ms/alcorn-county/district-1`) and hangs seats elected by district on them: Mississippi county
school board members, Tennessee constables and road commissioners. `isCountyElectionDistrictPlace`
spots them by name and slug together. They are not listed as towns or featured as cities; the
county page lists their seats with its own offices, each named for its district ("School Board,
District 1"); the district page 308s to the county; the seat's position page keeps its URL
under the district but its breadcrumb skips the district. In Nov 2026 this was 466 seat pages:
MS 214, TN 241, LA 7, VA 4.

### County-equivalents

Not every state calls its counties "counties". `canonicalizeCountyEquivalentName` in
`electionsHelpers.ts` normalizes these and returns `{ displayName, baseName,
suffixLabel }`. The suffix set is County, Parish, Borough, Census Area, City and
Borough, City and County, and Municipality. State rules are baked in: Alaska resolves
to Borough (but keeps City and Borough, Census Area, or Municipality when already
present), Louisiana resolves to Parish, an existing City and County is preserved, and
everything else resolves to County. This is why "Los Angeles County", "Jefferson
Parish", and "Prince of Wales-Hyder Census Area" all render consistently.
`stripCountySuffix` and `getCountySuffixLabel` are the utility companions.

### Place hierarchy and the /elections route tree

The hierarchy is state, county, city, then subplace. The route tree under
`src/app/elections/` is:

```
/elections
/elections/[state]
/elections/[state]/[county]
/elections/[state]/[county]/[city]
/elections/[state]/position/[positionSlug]                              (+ /candidates, a 308 to the position page)
/elections/[state]/[county]/position/[positionSlug]                     (+ /candidates, a 308 to the position page)
/elections/[state]/[county]/[city]/position/[positionSlug]              (+ /candidates, a 308 to the position page)
/elections/[state]/[county]/[city]/[subplace]/position/[positionSlug]   (+ /candidates, a 308 to the position page)
```

**The `/candidates` listing pages are retired** (strategy doc "Programmatic Overhaul Pt. 2", August
2026; Emily, 2026-10-06). The position page carries the candidate list itself, so each listing URL
is a permanent redirect to its position page (`src/lib/candidates-redirects.ts`, wired into
`next.config.ts`). They were never in the sitemap, and nothing on the redesigned pages links to
them. Their route files, the `candidatesHref` the position routes used to compute, and the
Position Candidates template type are all removed, so the redirects are the only thing answering
those URLs. Keep them. The hero's "View all candidates" button links to `#position-candidates` on
the same page.

**The pre-migration office URLs redirect too.** Before March 2026 the old app served offices at
`/elections/position/<race slug>` (`/elections/position/al/anniston/city-executive-mayor`). Nothing
answered them after the move, so about 54,000 addresses Search Console had 16 months of history for
returned 404 until November 2026. `src/app/elections/position/[...raceSlug]/page.tsx` now looks the
race up and 308s to `resolveRaceElectionHrefs`'s answer, which supplies the county a city slug
lacks. A slug with no race stays a 404. Keep it: it is the only thing answering those URLs.

Race slugs look like `state/[county]/[city]/[subplace]/positionSlug`. City and town
races often carry 3-part slugs that must be expanded to 4-level URLs by resolving the
county (`resolveRaceElectionHrefs`, `resolveCountySlugForPlace`,
`buildElectionPositionHrefFromRaceSlug`). Joint city offices use a subplace segment
(`buildSubplaceRaceSlug`); the API omits the county segment there, so lookups retry
with and without the county. `redirectCityRaceToFourLevelUrl` and
`redirectCityPlaceToFourLevelUrl` issue `permanentRedirect`s to canonicalize URLs.
Place facts (population, density, income, and so on) come from `PlaceWithFacts`
through `placeToFactsCards`, and `hasSuspiciousFactsMatch` guards against a city
inheriting its county's statistics.

Every route above emits a **self-referencing canonical** from its `generateMetadata`
(`alternates: { canonical: toAbsoluteUrl(path) }`), built from the same lowercased path
the page body hands to `toAbsoluteUrl`. Self-referencing is correct here because the
redirects above already 301 the non-canonical variants; the canonical's remaining job is
to collapse the variants that still render 200, mainly mixed-case segments
(`/elections/CA/...`) and tracking query strings. These are the site's largest content
type, so a route that ships without one puts tens of thousands of URLs back into
"Google picks the variant", and `src/app/elections/canonicalMetadata.test.ts` fails the
build if a new election route forgets. Keep the canonical path identical to the sitemap
URL for the same page (`buildElectionPositionHrefFromRaceSlug`); a canonical that
disagrees with the sitemap sends conflicting signals.

### What the per-state sitemap band lists

`fetchStateElectionSitemapEntries` (`src/lib/sitemap-entries.ts`) owns one shard per
state (`/sitemap/1.xml` … `/sitemap/51.xml`) and emits four things: the **state index
itself** at priority 0.8, then counties and districts, cities, and position pages at
0.7. The state is the only one of those that is not a row in the `/v1/places` response
— the place rows are the tiers *inside* the state — so it has to be pushed explicitly
from the state code. It was missed for a long time, which left all 51 `/elections/[state]`
pages out of every shard while everything beneath them was listed. If you touch this
function, keep that entry.

The municipal tier reads **two** `/v1/places` sweeps, `CITY_MTFCC` *and* `TOWN_MTFCC`,
concatenated before `buildCountyLookups`. Querying only `CITY_MTFCC` is the mistake
this band shipped with for a long time. Towns and townships are a different code from
cities, and wherever the township is the primary local unit — New England, but far more
of the corpus in the Midwest township states — a city-only sweep returned a fraction of
the municipalities. Measured against production when the second sweep was added, the 51
state shards went from 74,991 URLs to 90,369: **+15,327 municipal and municipal-position
URLs**, biggest gains PA +1,547, IL +1,397, KS +1,331, OH +1,315, MI +1,243. New England
was where the pattern was first spotted but it is a small part of the total.

Because that same sweep builds `citySlugToCountySlug`, towns also had no county mapping,
so `buildRaceEntries` dropped their position pages via `skipUnmappedCity` — which is why
fixing one query moved two tiers. `fetchStateElectionRouteParams` reads the same pair for
the same reason: if the two functions disagree, the sitemap advertises URLs that were
never prerendered. Use the constants, not the literals, and keep the two in step.

The position tier reads `/v1/races`, and **that endpoint is paged**. Since 2026-07-21 it
returns at most 1,000 distinct race slugs per call unless told otherwise (`pageSize` up to
5,000, `page` is 1-based), and the cap is silent: an unpaged `?state=PA` just stops at
the 1,000th slug alphabetically. Until October 2026 this band made one unpaged call per
state, so 15 state shards sat at exactly 1,000 position URLs and about 20 more just under
it, with every office past the cut rendering fine but never listed or prerendered.
`fetchAllStateRaces` now walks the pages at 5,000 a time for both functions. Two details
matter if you touch it:

- **The page size counts slugs, not rows.** With only `slug,positionLevel` projected the
  API skips its own dedupe, so a page can return more rows than `pageSize`. The walk
  stops on the first page with fewer distinct slugs than the page size.
- **A failed page never truncates.** A partial list looks exactly like a complete one,
  which is how the cap went unnoticed. In the sitemap the error propagates and the shard
  fails, so a crawler retries. In the route params it is logged and the state prerenders
  no position pages, so one upstream blip cannot fail a build; those pages still render
  on demand. A 404 on page 1 is how the API says a state has no races, and is treated
  as empty.

Three things not to "fix" while in here:

- **Town slugs carry their suffix** (`brattleboro-town`); the bare form 404s, so never
  derive the segment by stripping it.
- **Connecticut needs the county walk, not a sweep.** Both state-level municipal
  queries return CT rows, but with a planning region ("Capitol") for `countyName`, so
  none maps to a county and the two-sweep fix did not give it a single municipal URL.
  The towns are there:
  `/v1/places?slug=ct/<county>&includeChildren=true` returns the towns with a municipal
  mtfcc, which is how `/elections/ct/fairfield-county` links to 19 towns and why each of
  those pages returns 200. `fetchMunicipalitiesByCountyWalk` picks them up from the
  counties, and it fires **only when the state sweep finds nothing at all** — CT alone
  today, 8 extra requests on that one shard. Do not relax that gate to "the sweep looks
  sparse": walking every county nationwide is roughly 3,255 extra calls per build.
- **Connecticut's 21 cities are nobody's children.** `ct/hartford` carries a planning
  region and has the state as its only parent, so neither the sweep nor the walk places
  it. `knownCountySlugForCity` holds their historical counties, and the sitemap
  (`placeKnownCities`), county pages (`getCityPlacesByCounty`), search and the city page's
  wrong-county redirect read it. Until Nov 2026 these pages rendered but nothing linked
  them.
- **Upstream sometimes mislabels a town as a county.** `vt/halifax` is tagged county-tier
  while the real page is `/elections/vt/windham-county/halifax-town`, so one place can
  surface at two tiers. `dedupeByUrl` will not collapse that, because the two URLs
  genuinely differ.

### How the /people band is sharded

The band after the 51 state shards is `/people`, one profile per URL, and at 478,442
URLs (September 2026) it is the bulk of the site. It is split across
`PEOPLE_SITEMAP_SHARD_COUNT` files, `/sitemap/52.xml` upward.

**Shard on the person id, never on the name.** The band originally used the first letter
of the slug, which put 71,025 URLs in the `j` shard — over the sitemap protocol's
50,000-URL ceiling, which is a hard limit a crawler may reject the whole file for, and
`m` (44,915) and `d` (41,357) were next. First names cluster on a few letters and no
amount of re-splitting letters fixes that. Person ids are random uuids, so
`peopleShardForPersonId` (`parseInt(id8, 16) % PEOPLE_SITEMAP_SHARD_COUNT`) splits evenly
by construction: measured across all 478,442 live ids, the 64 shards land within a few
percent of 7,476 each.

Two things to keep in mind if you touch this:

- **Shard 0 is a real shard.** `if (shard)` is false for it, so a truthiness test hands
  it the whole corpus or nothing. Compare against `undefined`.
- **The shard is readable off the URL.** Any `/people/<name>-<id8>` lives in
  `/sitemap/${PEOPLE_SITEMAP_BAND_START + (parseInt(id8, 16) % 64)}.xml`, which is how you
  check a missing profile without running the sweep.

**When to raise the count.** The band's size is set by the upstream person table, so it
can cross the ceiling with no commit behind it and no failing unit test. Two things watch
for that: `peopleShardSizeWarning` logs from the serving route once any shard passes 80%
of the ceiling (40,000 URLs), and `integration/validate-sitemap-urls.test.ts` asserts the
limit per file when it is run against a real host. Either one firing means raise
`PEOPLE_SITEMAP_SHARD_COUNT`.

Raising it is safe and does not remove any file — the band grows on the end and every
existing id keeps serving. Lowering it would orphan the tail ids, so don't.

### Why a /people URL changes or leaves the band

**Who is listed.** `fetchPeopleSitemapEntries` lists a person when gp-api says they
published a profile, or when any candidacy or officeholder row names an office for them.
Nothing checks an election date, so election day passing removes no one: a candidate who
lost on Nov 3 keeps the candidacy row that lists them. A person with neither is a thin
profile, which renders `noindex`, so the band and the renderer agree.

**Weekly re-clustering moves a few hundred URLs.** Since gp-data-platform #982 (October
2026) the data platform re-clusters people every Tuesday, and the change reaches the site
the same day. Sitemap churn logs therefore show a removal spike on Wednesdays, a few hundred
`/people` URLs a week. Most are merges into another profile of the same person or renames
(the name part of the slug changes, sometimes the id8 too), and those 308 to the surviving
page. A handful each week come from a record with no successor and 404 by design. A
Wednesday spike is normal; a spike on another day is worth asking the data team about.

**The DDHQ-only profiles retired on Oct 7, 2026 answer from a generated map.** The #982
re-keying retired about 27,900 profiles that existed only in DDHQ data, with no survivor, so
the resolver had nothing to forward to and they 404ed for six weeks. The data team's per-URL
export (ClickUp DATA-2674, `ddhq_retired_indexed_earning.csv` in Drive) carries John's call
for each: a 308 to the office page where the race could be matched, otherwise 410 Gone, which
tells Google to drop the URL on the next crawl. `src/middleware.ts` answers them from
`src/lib/people-retired-ddhq.data.ts`, which `scripts/generate-people-retired-ddhq.ts` builds
from that CSV; the map is keyed on the whole slug, not the id8, so a live profile that shares
an id8 by chance is untouched. When the data team re-runs the export, re-run the script and
commit the result. These URLs were never in the sitemap after the re-keying, so nothing here
touches the band. The committed file is still a 12-row seed. The map is bundled into global
middleware, which Vercel caps in size, so the generator refuses to write a module over 400 KB
(`RETIRED_DDHQ_MAX_MODULE_BYTES`). The full ~27,900-row export will likely exceed that; if it does,
move the lookup to the `/people/[slug]` route or a data store instead of raising the budget.

**Losing the only office drops a profile with no redirect.** If an upstream change removes
or detaches a person's only candidacy or office row, their page still loads but goes
`noindex` and leaves the band. Nothing redirects, because the URL did not move. Example:
gp-data-platform #1313 (Nov 4, 2026) hid BallotReady races superseded by a re-created copy,
and about 440 candidates sourced from Techspeed were still attached to the old copy, so they
dropped out on Nov 5 until the data team re-attached them. That is a data problem: escalate
it, do not loosen the listing rule here.

### Joint offices eat place slots

A combined office (Indiana's Clerk/Treasurer, Montana's Clerk/Recorder/Surveyor,
California's Clerk/Recorder) is slugged upstream with a real slash per joined office:
`mt/gallatin-county/county-assessor/treasurer-joint`. Those extra segments have to go
*between* the place and `/position/`, because the position slug is a single route
segment and is fed straight back to `getRaceBySlug`. So the URL is
`/elections/mt/gallatin-county/county-assessor/position/treasurer-joint`, with the
office name sitting in the slot a city would normally occupy.

The index pages (`/elections/[state]`, `[county]`, `[county]/[city]`) build their
office links with `buildPlaceRacePositionHref(placeSegments, race.slug)`. Do not
hand-roll this: slicing the slug at a fixed depth folds the extra segments into the
position slug, and `.pop()` drops them, and both shapes 404 while looking plausible.
A September 2026 crawl found 516 such 404s, concentrated in Indiana towns and Montana
counties but present in at least 17 states.

The position pages have the mirror-image problem. They receive those extra segments as
route params, so `/elections/mt/gallatin-county/county-clerk/recorder/position/surveyor-joint`
parses as city `county-clerk`, subplace `recorder`. Building a breadcrumb straight from the
params links back to `/elections/mt/gallatin-county/county-clerk`, which 404s, and writes that
404 into the BreadcrumbList JSON-LD as well. A September 2026 crawl found 466 such breadcrumb
targets across 20 states.

`buildPlaceRacePositionHref` cannot fix that: it builds forward `/position/` hrefs and needs
the place handed to it. On a position page the authoritative place is the one the page already
resolved (`cityPlace`, which falls back to `race.Place`), so the position routes gate each place
crumb on `isRealPlaceSegment(cityPlace.slug, city)` and drop the ones the place slug does not
contain. It is membership rather than a tail match because the resolved place can sit *below*
the segment being checked, which is the real-subplace case the neighbouring `isRealSubplace`
check covers.

Because the route tree stops at four place levels, an office combining four or more
roles cannot be addressed at all. `buildPlaceRacePositionHref` returns `undefined`
there and `ListOfOfficesBlock` lists the office without a link rather than linking to
a page that cannot exist. Giving those offices a real page needs a different URL
shape, which is a separate piece of work.

### When election day ends

Election dates arrive as calendar days (`2026-11-03`), and every "has this race
happened yet" check compares them to today's date **in Pacific time**, through
`startOfElectionDay` in `src/lib/electionDay.ts`. A race stays upcoming until
midnight Pacific, after every state's polls have closed. Never compare an election
date with `Date.parse` or `Date.now()`: a date-only string parses as midnight UTC,
which ended election day at 7pm Eastern the evening before and turned every
candidate on that day's ballot into a past candidate. The servers also run on UTC,
so "today in local time" on Vercel ends election day at 7pm Eastern while polls are
still open. The one exception is the election-api "upcoming" query filter, which
reaches a day back on purpose (`upcomingSinceDateOnly`).

### Templates: global vs custom, and three-tier resolution

Editor-facing how-to (Studio steps, preview targets, clone workflow):
`docs/election-templates-manual.md`.

`ElectionTemplateType` is one of `locationState`, `locationCounty`, `locationCity`,
`locationDistrict`, `position`, `candidateProfile`, or `personProfile` (plus a
deprecated legacy `location`). The old `positionCandidates` type was retired with the
`/candidates` listing pages; its `globalTemplate_positionCandidates` document still sits
in the dataset but nothing reads it and Studio no longer lists it. `resolveElectionTemplate` in `electionTemplates.ts`
picks the page's blocks in three tiers, most specific first:

1. Custom. `goodpartyOrg_customTemplate` docs matched by `list_targets`
   (`field_electionTargetType` is `place`, `position`, or `candidate`, plus
   `field_electionTargetSlug`). Scored by specificity: `TARGET_TYPE_RANK` (candidate
   3, position 2, place 1) times 1000 plus slug depth times 10. Ties break on lower
   `field_priority`, then most recent `_updatedAt` (`pickBestCustomTemplate`). Place
   targets match by prefix.
2. Global. `goodpartyOrg_globalTemplate` for that type; location types fall back to
   the legacy `location` type.
3. Code default. `getCodeDefaultElectionTemplate(type)` builds from in-code seed
   sections, with `UNRESOLVABLE_SEED_BLOCK_TYPES` stripped (see the GROQ gotcha
   below). This is the last resort.

The result is `{ pageSections, source: 'custom' | 'global' | 'codeDefault', tokens }`.

### Token resolution

Templates contain bracketed placeholders like `[office name]`. `KNOWN_ELECTION_TOKENS`
in `resolveTokens.ts` is the full set: `[State] [County] [City] [District] [County or
City] [office name] [office] [location] [candidate name]`. `resolveTokens(value,
tokens)` does plain string replacement. Any known token that is not supplied for that
page is stripped to empty, so a raw `[token]` never renders (it warns outside
production). Token maps are built by the `build*Tokens` helpers in
`electionsTemplateHelpers.tsx` (for example `buildProfileTokens`,
`buildPositionTokens`). Callers must `stegaClean` strings
before passing them in.

## The GROQ schema vs projection gotcha

This is the classic silent-failure trap, documented in `.cursor/BUGBOT.md`.

Sanity schema field names and GROQ-projected names are different. Seed data in
`electionsTemplateSeedSections.ts` uses CMS schema field names (`ctaMessaging`,
`ctaAction`, `ctaBlockDesignSettings`, `ctaAssets`, `smallCtaMessaging`). Page section
components read GROQ-projected names after fetch (`overview`, `primaryCTA`,
`designSettings`, `image`, `title`, `block_summaryText`) because `ctaBaseGroq` in
`src/sanity/groq.ts` renames them during projection. So a PageSection wrapper reads
`section.overview`, not `section.ctaMessaging`. Write it against the schema names and
it silently renders empty.

The code-default seed templates bypass GROQ entirely, so they must use the raw schema
names. Any block whose data only materializes after GROQ projection or reference
dereferencing cannot survive the code-default path, so it is listed in
`UNRESOLVABLE_SEED_BLOCK_TYPES` in `src/lib/electionTemplateDefaults.ts` (currently
`component_carouselBlock`, `component_ctaImageBlock`, `component_ctaBlock`,
`component_ctaBannerBlock`) and stripped from the last-resort fallback so it stays
content-light but never visibly broken.

## What you can change vs what to escalate

### Safe to change here (agent-doable)

These are self-contained, pure functions in this repo with `.test.ts` neighbors. They
are good agent targets: read the test, change the function, add a case, run
`bun run typecheck` and `bun test`.

- MTFCC classification (`isCityOrTownMtfcc`, `isDistrictMtfcc`,
  `isStateIndexDistrictPlace`).
- County-equivalent canonicalization (`canonicalizeCountyEquivalentName`,
  `stripCountySuffix`, `getCountySuffixLabel`).
- Slug and URL building (`buildRaceSlug`, `buildSubplaceRaceSlug`,
  `resolveElectionPositionFromRaceSlug`, `buildElectionPositionHrefFromRaceSlug`).
- Template scoring and selection (`scoreCustomTemplate`, `pickBestCustomTemplate`).
- Token maps (the `build*Tokens` helpers and `resolveTokens`).
- SEO and JSON-LD builders (`buildFAQSchema`, `buildPositionPageSchema`,
  `buildBreadcrumbSchema`, `buildDynamicFAQItems`).
- Place-facts formatting (`placeToFactsCards`, `hasSuspiciousFactsMatch`).

### Privacy takedowns ("remove this person's page")

Support applies a takedown in the admin console, which records it in gp-api. Three
things then happen on this site, and they are separate:

1. **The person's own `/people` page.** `loadPersonProfile` reads the removal
   straight from gp-api and renders the "removal requested" states, which drop
   the photo, bio and every authored field while keeping a crawlable name.
2. **Everybody else's page.** A person's photo also travels on their candidacy
   and officeholder records, which is what the "Other Candidates" and "Nearby
   Officials" cards on *other* profiles read. Those come from gp-api's election
   endpoints, which know nothing about removals, so the cards are filtered here instead:
   `getRemovedPersonIds` reads gp-api's `/v1/public-person-profiles/unlisted`
   feed and `buildOtherCandidateCards` / `buildNearbyOfficialCards` drop the
   photo for anyone in it.
3. **The legacy `/candidate` page.** That route renders its own page whenever the
   redirect is off or the candidacy row has no person, and the candidacy row
   carries its own copy of the photo. `candidateAvatarUrl` applies the same rule
   to the hero and the link-preview image, so a takedown no longer leaves the face
   up at the old URL. Before that this route read the candidacy photo directly,
   which is how a removed person's photo stayed live on `/candidate` after every
   other surface had dropped it.

If that feed cannot be read, every card and `/candidate` photo is dropped rather than
risking republishing one. A takedown propagates immediately because gp-api tells
`/api/revalidate-person` that the person's `unlisted` status changed, and the
route busts the feed's cache tag as well as the person's own. What refreshes
every other read on these pages is in `docs/page-refresh.md`.

When the person asks for the URL itself to stop answering (no "removal
requested" page and no redirect), add an entry in Studio's Redirects with
"Remove Page (410 Gone)" on. `src/middleware.ts` answers it with a 410 before the
route runs, for every `/people/*-<id8>` slug with the same id, the bare
`/people/<id8>`, the legacy `<name>-<full uuid>` form and percent-encoded
spellings (`findRedirectRule` in `src/lib/redirect-map.ts`). It does not replace the
admin-console takedown. A failed refresh keeps the last good rules, but a cold
instance that cannot read Sanity at all carries on without CMS rules and the
route serves whatever gp-api says, so keep both in place.

Note this suppresses only what *we* publish. The image itself is usually hosted
by BallotReady and stays live at its own URL, so a genuine takedown request also
has to go upstream to them.

### Linking to a person: always `/people`, never `/candidate`

`/people/<base>-<id8>` is the one canonical home for a person.
`/candidate/<slug>` is a legacy path that 308s there whenever the candidacy row
carries a `personId` (see `src/app/candidate/[...slug]/page.tsx`), so linking it
buys a guaranteed redirect hop and nothing else. A full-site crawl in September
2026 found 31,211 such hops — 85% of every internal redirect on the site — all
from the candidate cards on the position pages.

So when you build a link to a person:

- **Have a `personId`?** Build `/people/${buildPersonSlug(name, personId)}`
  (`src/lib/personSlug.ts`).
- **Have the person's spine row?** Prefer `buildPersonSlugFromBase(person.slug,
  id)` — the mart's own `Person.slug` is the authoritative base.
- **Neither?** `/candidate/<slug>` is still correct. Those rows have no `/people`
  profile, so that route serves its own page instead of redirecting.

The slug rule is `<slugified name>-<first 8 hex of personId>`, and the id8 suffix
is what the resolver actually looks up. Getting the *base* wrong is not fatal but
is not free either: the resolver answers a near-miss base with a 308 to the real
URL, so a wrong base costs an avoidable redirect hop.

Two traps in the base, both verified against live data:

- **Apostrophes and periods are deleted, not turned into separators.** The mart
  has `robert-obrien`, not `robert-o-brien`; `tj-mcsparrin`, not `t-j-mcsparrin`.
  `slugifyName` handles this — do not hand-roll a slugifier.
- **The candidacy row's name and the person row's name genuinely disagree**
  for about 0.8% of rows: nicknames (`Eugene Bice` / `ej-bice`), middle names
  (`Richard Brooks` / `richard-louis-brooks`), and upstream typos
  (`Chris Bright` / `chirs-bright`). Nothing in this repo can reconcile those, and
  they are not worth chasing — they land on a single 308. This is the reason to
  prefer the spine row's slug whenever you have it.

### Linking to a race or a place: the county segment is not optional

A city or town race slug usually omits its county (`nc/greensboro/mayor`). Handed
to `buildElectionPositionHrefFromRaceSlug` with no county lookup it falls through
to the generic segment-count branch and yields
`/elections/nc/greensboro/position/mayor`, which is a *working* URL — it 308s to
`/elections/nc/guilford-county/greensboro/position/mayor` — and therefore a silent
one. The same September 2026 crawl that found the `/candidate/` hops above found
4,797 of these, every one of them from the `/people` profile template: ~36,900
internal link instances pointing at ~4,800 redirects.

So resolve the county before you build the link. There are two ways, and which one
fits depends on what you are holding:

- **One race, and you can afford a fetch:** `resolveRaceElectionHrefs`
  (`electionsApi.ts`) takes a slug, fetches the race for its place, and returns
  both the position and candidates hrefs. `/candidate` uses this.
- **Several slugs at once:** `getCitySlugToCountySlugMap(state)` builds the whole
  state's city → county lookup off the cached `/v1/places` responses, and you pass
  it as `citySlugToCountySlug` to `buildElectionPositionHrefFromRaceSlug`. `/people`
  uses this — `loadCityCountyLookup` in `peopleProfile.ts` builds it once per
  profile and every `/elections` link on the page (position href, each breadcrumb
  crumb, each "Recent Experience" row, and the "Explore Elections" tier, which is
  read back off the position href) is built through it.

Both degrade to the county-less URL rather than to no link at all when the county
cannot be resolved: a redirect beats an unlinked row. The sitemap is the one
deliberate exception — it passes `skipUnmappedCity` and emits nothing, because a
sitemap should advertise canonical URLs only.

#### Ask the lookup, do not read the slug

A follow-up crawl (2026-09-18) found 347 of these links still redirecting, in
shapes the first pass had pre-filtered out before ever consulting the lookup.
Each pre-filter looked like a cheap way to skip a pointless fetch and was wrong:

- **The position level is not the place level.** A judicial, county or
  district-attorney office is routinely seated in a city
  (`nv/las-vegas/justice-of-the-peace-judicial`), so gating the city branch on
  `CITY`/`LOCAL` misses them.
- **A `-county` tail does not mean the segment is a county.** Where two cities in
  a state share a name the feed disambiguates the *city's* slug with a county
  suffix, so `tx/reno-lamar-county` and `oh/oakwood-cuyahoga-county` are cities.
  `looksLikeCountySlugSegment` cannot tell them apart, and note that the feed's
  `countyName` for these rows names the *other* county — `oh/oakwood-cuyahoga-county`
  canonicalises under `oh/montgomery-county`. That is an upstream data problem;
  read it off the lookup rather than trying to correct it here.

A hit in the lookup is itself proof the segment is a city, so ask it and let a
miss be a miss. A genuine county race costs one cached place-list read.

Two fallbacks sit behind the state sweep, both in `getCitySlugToCountySlugMap`
and `resolveCountySlugForCitySlug`: the county walk for Connecticut, whose
statewide municipal queries map to no county (the same workaround
`sitemap-entries.ts` and `resolvePlace.ts` each carry), and a per-place lookup
for the scattered cities a healthy state's sweep still misses.

#### Not every URL segment is a place

The position routes fill their place slots positionally, and a joint office
spends one segment per combined role, so
`ga/state-insurance-commissioner/fire-safety-commissioner-joint` puts an office
name in the county slot. Anything that slices a position href back into place
crumbs has to check each segment against the slot it sits in, or it links office
names as places: that was 346 breadcrumb 404s on `/people` in the same crawl, and
the same bug the position pages fixed with `isRealPlaceSegment`. `/people` has no
resolved place to check against, so `isRealPlaceSlot` in `peopleProfile.ts`
checks slot 1 against the state's county slugs and slot 2 against the city
lookup. Counties only in slot 1 — a city there means the expansion never
happened. Nothing below the city is ever linked, because every subplace-depth
`/elections` URL in the sitemap is a joint office.

Slot-aware matters as much as the check itself: a place name containing a slash
("Choctaw/Nicoma Park Schools") splits across two slots, and `ok/choctaw` is a
real city, so in the county slot it resolved — and sent the "Explore Elections"
band to a different county's towns.

The same slash can give a city or township's own slug an extra segment.
"Rainy Creek/Cheyenne Township" is `sd/pennington-county/rainy-creek/cheyenne-township`,
the only such place in all 51 shards (October 2026). Its page lives under its last
segment (`/elections/sd/pennington-county/cheyenne-township`), so four things look
it up by the place's own slug: the city page reads its races through it when the URL
slugs miss, the city position route tries `<place slug>/<position>` last,
`resolveElectionPositionFromRaceSlug` sends a race whose prefix is a known city slug
to the city route rather than the subplace one, and the subplace route 308s the old
split URL to the city-level one.

#### A list that pages or filters must hide rows, not drop them

Crawlers read the server HTML and never click Show More or type in a search box.
A `'use client'` block that slices or filters its array before rendering ships
only the visible rows as `<a>` tags; the rest travel as data in the RSC payload,
which no crawler follows. The counties-and-cities index did this: `/elections/mi`
linked 24 of its 593 places, so most Michigan counties had no link from their
state page (November 2026). `ElectionsIndexBlock` now renders every row and puts
`hidden` on the ones past Show More or outside the search. Put `hidden` on an
element with no Tailwind display class (a bare `<li>`), or the class wins and
the row shows. Measured on `/elections/mi`, all 593 links add about 8 KB
gzipped (45 KB to 53 KB).

### Not fixable here, escalate

Candidate claimed-vs-unclaimed state and any "my profile is wrong" bug is a data
lineage problem, not a marketing-site code bug. `src/app/candidate/[...slug]/page.tsx`
calls `buildSectionOverrides`, which stitches together the candidacy record from
gp-api's election endpoints, the claimed campaign from gp-api (`findCampaignByRace` ->
`/v1/public-campaigns`), claimed website content
(`claimed.website.content.about.bio` and `.issues`), stances, and custom issues. The
`isClaimed` flag and most of the fallbacks flip based on whether that gp-api lookup
succeeds. When a candidate page shows the wrong claim state, wrong bio, wrong issues,
or missing photo, the cause is almost always upstream: the product account, the
HubSpot company record, or the Candidacy record across gp-api's account and
election data and HubSpot are not linked or not in sync. Nothing in this repo can correct that.

If the agent concludes a bug is in this category, it should not attempt a code fix. It
should explain in plain language what is happening (for example, "the candidate has
not been matched to a claimed campaign in our backend, so the page falls back to the
public record") and route the user to an engineer or support to fix the underlying
data.
