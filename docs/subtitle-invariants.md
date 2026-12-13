# Playback and batching invariants

## Active-sentence lookup

Assume a fixed array of sentences with numeric timestamps. A sentence covers time
$t$ exactly when $s_i \le t < e_i$. Among covering sentences the renderer
chooses the largest start time, breaking ties by lowest original index.

The fast path verifies $s_i < e_i$ and $e_i \le s_{i+1}$ for every adjacent
pair. These inequalities imply strictly increasing ends and disjoint coverage.
A cached sentence satisfying the coverage predicate is therefore the unique
answer regardless of the preceding query, including after a backward seek.

Otherwise the lookup computes the first index $k$ whose end is greater than
$t$, using the array length when there is no such index. For real $t$ the loop
invariants are that every index below `lo` has end at most $t$, and every index
at or above `hi` has end greater than $t$. They hold initially by empty ranges.
Strictly increasing ends preserve them when either half is discarded.
Each update strictly decreases `hi - lo`, so termination gives `lo = hi = k`.
Earlier intervals have expired. If interval $k$ starts after $t$, all later
intervals do too. Thus checking the start of $k$ decides coverage.

For irregular tracks, after inspecting any prefix the linear scan holds the
first covering sentence with maximal start in that prefix, or no sentence.
Only a covering sentence with a strictly larger start replaces the selection.
Induction on prefix length proves the same selection rule for the entire array.

## Prepaint boundary counterexample

For cues [0, 10) and [11, 20), time 10 and a lead of 1, the renderer shows
neither cue. The previous prepaint check counted time 10 as covered and returned
null. The corrected check returns 11. The playback property test enumerates this
relationship on a scaled grid, including simultaneous starts and reversed order.

## Batch partition

At the start of each outer iteration the concatenated output is exactly the
input prefix ending before index i. The inner loop consumes at least one item
and advances i by one per accepted item. Appending the slice from the saved
start through i preserves the prefix invariant. Since i is bounded by the array
length, termination gives the whole original sequence, in order and without
duplication. An individual item longer than the character budget is admitted
alone. For example a five-character item under a four-character budget disproves
an unconditional character cap. The property test exercises this exception.

These arguments cover immutable timeline snapshots and batch partitioning.
Browser event ordering, network responses, and provider behavior are outside
their assumptions.

## Verified interpolation

For a disjoint timeline, any interval containing the query is the unique
answer. Consequently even an arbitrary estimate is sound if checked against
both endpoints before returning. Rounding, gaps and nonuniform spacing can
cause a miss, which leaves the binary search unchanged. A uniform grid is a
favorable benchmark. A track containing one long pause can defeat the estimate.
Worst-case query time remains logarithmic for disjoint tracks and linear for
overlapping tracks.

## Translation identity

Take the five normalized strings (source language, target language, engine,
case-sensitive model or scope, source text). JSON parsing is a left inverse of
array serialization on this domain. Thus identical serialized strings imply
identical tuples by applying the parser to both sides. This proves injectivity
before hashing. It cannot prove injectivity of SHA-256 over arbitrary strings.

Previously model "m:7b" with text "hello" and model "m" with text "7b:hello"
both produced the suffix "m:7b:hello". Lowercasing also conflated distinct
model paths. At the page message boundary, "gift" requested from English and
German was previously cached under the same automatic source language.

For the old fallback hash, 31 × 65 + 97 = 31 × 66 + 66. Hence replacing
"Aa" by "BB" after any common prefix leaves the state unchanged, and identical
suffixes preserve equality. Without Web Crypto the new fallback stores the
prefixed tuple directly, using more space and exposing the normalized fields
to readers of the key. The SHA-256 path remains standard in extension contexts.
Existing entries use the old format and will miss on first access.

## Merged-segment recovery

Assume every multi-item response merges all segments, each singleton succeeds,
and each split creates two nonempty strictly smaller groups. The number of
requests for n positive inputs is 2n − 1. A singleton costs one request.
Splitting after k items gives 1 + (2k − 1) + (2(n − k) − 1) by induction.
Concatenating left then right preserves order by the same induction. This
excludes HTTP failures, which must propagate without bisection.

## Regression coverage and limits

| Historical behavior | Generated checks |
| --- | --- |
| v0.2.0 service errors | Six HTTP statuses across four batch sizes in wuf-fix-mismatch-fallback |
| v0.2.2 model paths and Riva instructions | Catalog pairs and repeated prompts in wuf-provider-properties |
| Hyperlink preservation | Marker pairs, labels and corruptions in wuf-provider-properties |
| Subtitle timing and scheduling | Two-cue grid and pending subsets in wuf-playback-properties |
| Rejection isolation | All 16 four-item rejection masks in wuf-provider-properties |
| Shorts identity | Route, suffix and query combinations in wuf-playback-properties |

This is a partial inventory of the 15 local commits. Later sections cover
visibility, cancellation, authentication, and refresh race properties. The
initial import (167f88c), theme changes (5ee3d1c), cross-frame lifecycle and
historical fixes embedded in feature commits still need a per-diff audit.
Tests added in a commit do not necessarily correspond one-to-one with bugs.
The previous topic classifier introduced in 067cf26 is no longer present.
Its removal does not establish correctness of the surviving subtitle pipeline.

## Workload limits

Run npm run build followed by node scripts/bench-subtitle-lookup.mjs and
node scripts/bench-translation-runtime.mjs. The second harness measures the
background message handler with a simulated 20 ms provider and a memory cache.
It excludes DOM extraction, playback, rendering, real inference and persistent
storage. Cold and warm requests exercise different paths.

A cold request requiring one provider response takes at least the response
latency L. If its baseline is B, a 100× improvement requires B ≥ 100L with
the same provider latency. A 22 ms baseline and a required 20 ms wait bound
speedup at 1.1×. This refutes a universal 100× target for unchanged providers.

## Google batch concurrency and order (ac1b958)

The previous implementation ran a three-worker queue inside each protected
paragraph. Three simultaneous paragraphs with three prose pieces each yielded
nine simultaneous requests. A separate failure trace started five requests
after a batch of twelve had its first request fail and its other two initial
requests finish on the next event-loop turn.

For one invocation, let U be the number of distinct nonblank prose fragments.
The new map is populated before any request starts. Updating an existing map
value leaves the set and iteration order of keys unchanged. Each synchronous
iterator advance claims a different key, and each of min(3,U) workers awaits
its own request before claiming more work. Thus at most three requests can be
active within this invocation. Once a worker observes a failure and sets the
stop flag, no sibling can pass the next dispatch check. Already dispatched
requests can finish. Separate calls have separate limits.

On success each even-indexed nonblank piece is replaced by its own map value.
Odd-indexed captured markers and blank pieces pass through unchanged. Joining
the pieces in the original row order reconstructs the output independently of
completion order. This assumes equal prose under the same request options
should share one translation. It does not assert a stochastic provider would
return identical answers for two separate calls.

Run node scripts/bench-google-batch.mjs after building. The transport waits
5 ms per request. 600 unique inputs still require 600 calls. With only three
unique inputs the request count drops from 600 to three. These are provider
batch measurements, not a replay of a typical YouTube or webpage session.

## Cancellation and cleanup (3150de4)

Previously an abort after receiving headers but before calling blob() could
still yield a successful read with a transport that ignored cancellation.
The property matrix exercises cancellation before and during consumption and
normal completion for every supported convenience reader. A separate HTTP
fixture exercises stalled responses and error bodies.

The first termination callback stores its error synchronously before aborting
the transport. Later termination callbacks see that error and return. Cleanup
sets its guard before removing the listener or clearing the timer. Every later
cleanup call returns immediately. Therefore each installed listener is
explicitly removed at most once, including when termination races with the
reader's finally block. A completed read, failed fetch, explicit body cancel,
or deadline calls cleanup at least once under normal event-loop progress.
Direct stream reads and cloned responses are outside the reader wrapper.

## Worker selection and retry timing (e7a1da6, ecbbfaa)

Assume a session has unique sentence IDs, finite timestamps that do not change
after installation, asynchronous timers, a monotone clock and a fixed playback
sample for each selection. The worker validates nondecreasing starts and ends
once during installation. Equal endpoints and overlaps are allowed. Sorting
only by start is insufficient. For [0,100), [1,2), [3,4) at time 50, binary
search over unsorted ends can discard the only active interval. Such a session
uses the full scan.

With nondecreasing ends, lower bound finds the first end strictly greater than
the playback time by the same partition argument as active-sentence lookup.
Nondecreasing starts imply that after the first start beyond the horizon no
later sentence is eligible. Thus the bounded scan retains every eligible
sentence in input order, including starts exactly on the horizon. Its work is
O(log n + k) per selection for k intervals in the window. A seek recomputes
the bounds without relying on prior playback direction.

For each pending candidate outside the in-flight set, readiness requires both
the sentence retry and engine cooldown to expire. Its earliest dispatch time
is their maximum. By induction over the scanned prefix, the running minimum of
these maxima gives the first time any candidate can dispatch, with infinity
for an empty set. If no candidate is ready and capacity exists, one timer for
that minimum suffices. A full slot releases through the completion callback,
which wakes the worker. A seek must trigger a fresh wake. Old timer callbacks
are ignored by identity after replacement.

The old generation guard accepted NaN because NaN <= 1 is false, yet NaN
cannot equal itself at completion. Infinity prohibited all subsequent finite
generations. With the new finite guard, each accepted generation is strictly
greater than the previous maximum, initially zero. Induction establishes that
a completed request from a replaced session cannot pass the active-generation
check. This assumes generations are supplied as distinct representable numbers.

The retry property enumerates 64 length-three words over invalid response,
timeout, cancellation and rejection. A dispatch increments attempts before
invoking the provider. Only attempts below three may become pending again.
An in-range local timeout consumes the sole timeout retry on its first retry.
Therefore no trace can dispatch a fourth attempt for the same session and ID.

Run node scripts/bench-subtitle-worker.mjs after building. The fixture includes
session setup and 1,000 wakeups on 10,000 sentences, with 115 ordered dispatches
and immediate simulated responses. It measures scheduling, excluding real
translation, DOM work and rendering.

## Model catalog and picker races (3150de4)

A refresh originally compared two counters after waiting for the catalog.
Typing into the endpoint or API key field before blur changed neither counter.
A response for the old credentials could therefore populate the new form.
The shared picker now also checks the trimmed endpoint and key after the wait.

Assume a single JS event loop, settled fetches, edit events delivered for
selection changes, and counters below the safe integer limit. Each update
increments its picker’s refresh token synchronously. Only the latest update
can pass the equality check and release its refresh lock. The selection token
increments on input, including the input event generated by a dropdown choice
or clear. If any selection changed since dispatch, the final comparison fails
and the response cannot overwrite the selection. These checks apply equally to
successful and failed fetches. They do not guarantee liveness if fetch hangs.

For one form, identical endpoint and key pairs reuse the currently pending
request. The cleanup callback deletes the entry only if the promise is still
the current one. Therefore an older settlement cannot evict a newer request.
After settlement a manual refresh can fetch an updated list. The tests cover
one to three controls, credential replacement, and 32 combinations of edit,
completion order and response outcome.

Consider two Watchdog records with canonical IDs source and target, with
source.path equal to target. Removing every path alias removes the actual
target. Checking aliases before checking all IDs also resolves target to
source if source appears first. Catalog filtering now gives recognized
canonical metadata priority over the path set. Resolution checks the entire
ID set before looking for aliases, independent of ordering. Watchdog's reserved
default value is handled separately. Two noncanonical aliases with the same
spelling remain ambiguous and resolve to the first matching entry.

## YouTube comment translation (1d8b2ca, c5f562a)

The content script formerly requested settings once at queue creation and once
per batch. A title plus 300 unique comments at one item per batch therefore
required 302 settings reads. The content script now takes one snapshot for
engine, target language, model override, display and batching. Background
provider resolution still uses the settings available to the background
handler. This change does not freeze the entire extension configuration.

The old content cache conflated identical prose sent to two models with the
same engine and language. The replacement groups source strings within one
queue invocation. After processing any prefix, each unit appears exactly once
in the list indexed by its source string. Appending a new unit only updates
that list. Iterating the first member of each list therefore sends each unique
source once, assuming no provider-internal retries. Equal prose shares the
same response or failure. Each copy retains its own DOM signature and inline
node map. A later queue uses a fresh grouping and relies on the background
cache for cross-run reuse.

An extra translation used to be silently ignored. Each response must now have
the requested length and contain nonblank text at every requested index before
the first write. This detects holes, missing and extra segments. Equal-length
reordering by a remote provider cannot be detected from length alone.

For a nonempty incremental pass let C count previously completed applications
and N count current pending elements. Initialize completed to C and total to
C + N. A successful mount increments completed. A stale or disconnected node
or failed title insertion decrements total. A failed batch leaves its members
outstanding. Each element is processed at most once, so total minus completed
counts remaining and failed elements and cannot go below zero. The next pass
rebuilds N instead of adding retries to an old total. C is cumulative across
passes and does not count only nodes still visible on screen.

An idle scan still checks DOM signatures. It skips layout reads for elements
that retain their translated marker after that check. A changed signature
invalidates the marker before filtering, so a replaced comment can be collected.
The property tests cover both comment renderers, hidden and secondary elements,
author metadata, duplicate text, failed mounts and repeated retries.

## WuPage parity

Run `WUPAGE_SOURCE=outputs/wupage-oracle-v1.5.5 npm test` with the independent
source cached locally from upstream commit a6ddfe5f7ad40db875c460148df1fb071f2e53f1.
All 56 recorded hashes matched. The cache is ignored by Git. Other checkouts
can point WUPAGE_SOURCE at an independent v1.5.5 checkout.

For short distinct strings and the fixture's default online settings, sizes
1, 15, 16, 17, 31, 32 and 33 matched upstream request grouping and output.
This is a bounded check. Character limits can split longer items earlier.

## Watchdog readiness and authentication (3150de4)

Two concurrent loopback requests for /a/v1 and /b/v1 previously shared
one readiness promise by origin. A 200 on the first path masked a 403 on
the second. For finite timeout options, the new JSON tuple distinguishes
effective probe URL, model, credential and timing policy. Watchdog routes
on the same origin share /api/status, including /v1 and /v1/chat/completions. During ordinary
non-reentrant dispatch, the pending promise is stored before the next call
and removed on settlement. Identical requests share a probe while pending.

The three management message handlers obtain the stored key only when the
requested endpoint string equals the configured runtime URL. A different
path, host spelling or port does not inherit it. Tests cover the initial
request headers with a mocked transport. They make no claim about redirects.

## Display window proof

Assume finite positive-duration cues appended without later mutation. Session
resets and OpenCC replacements supply new arrays. Stable sorting by start
retains arrival order among equal starts. Let E[i] be the maximum end through
i. The recurrence E[i] = max(E[i-1], end[i]) proves monotonicity by induction.
The first E[i] > t must come from end[i], since every preceding end is at
most t. If start[i] > t there is no covering cue and i is the nearest future
start. Snapping to that start cannot revive any earlier expired cue. Otherwise
i covers t. Scanning from i through starts at or before the effective time
therefore includes every covering cue, preserving tie order. The next change
is the minimum of all still-active ends and the first subsequent start.
An interval ending at 10 expires at 10, so the old timer at 11 was late.

An ordered append updates one prefix entry. An inversion triggers stable
sorting and prefix rebuilding. Queries take logarithmic search plus the
candidate range, which can still span the track for nested cues. In-place
timestamp edits violate the snapshot assumption. Run
`node scripts/bench-display-window.mjs` after building for a comparison
excluding DOM rendering, provider time and one-time setup.

## Locale identity

A prefix comparison accepted kok as ko and frs as fr. Splitting at the first
hyphen or underscore and comparing the whole lowercased primary subtag
prevents a longer language identifier from matching a shorter one. Chinese
uses the second subtag to distinguish the existing traditional variants.
This is application fallback logic, not full language-tag canonicalization.

The default dictionary now defines the key union. Each other locale is a
record over that union, so omission is a compile error. The runtime test checks
key order and membership for each locale. A byte comparison of the serialized
exports before and after the change preserved all 1,144 translation values.

## Packaged module closure

The release removes index.js. For each production ESM entry, recursively
resolve every static import relative to the importing file. The visited set
starts empty and each file is read once before descending, so cycles terminate.
If every resolved path stays in the output directory and index.js is absent
from the visited set, removing that entry cannot disconnect any static import.
Computed dynamic paths are outside this argument. The graph test checks the
emitted module markers for OpenCC and the locale dictionary as well.

After npm run build:store, run
`WUF_MODULE_ROOT=dist/wuf-store node --test tests/wuf-{module-graph,wupage-edge}.test.mjs`
to exercise the actual store directory. The unpacked development JS fell from
3,667,690 to 2,010,891 bytes. Store JS fell from 2,017,260 to 1,935,760 bytes.
These uncompressed build measurements do not count as source deletion.

## Explicit local webpage models

Previously an explicit local model was prepared before the cache lookup and
again by the inference client. Both probes occurred on a single-chunk miss.
A hit still contacted the server. The explicit-model path now checks the
cache before calling the inference client. Every validated hit continues
directly to the next paragraph. A single-chunk miss with no repair makes
one inference call, which owns readiness. The server-default Watchdog path
still resolves the active model first because its identity affects reuse.

Cache scope version 6 includes credential and generation parameters. Changing
the key or temperature previously yielded the same scope. With a digest, the
serialized scope is hashed before storage. Authenticated requests bypass
this cache without a digest to avoid storing the credential in a literal key.
A hit does not check remote credential revocation. Clearing local cache removes
those entries. Old version 5 entries miss after the change.

## Runtime cache identity

For wuf:translate-text the old subtitle tuple omitted temperature. A repeat
with 0.7 after 0.1 returned the first response. Manual requests could read
with an absent override but write with a nonempty resolved model. The common
identity now contains purpose, provider snapshot, request context, placeholder
mode and effective OpenCC settings, alongside source, target and engine.
For an unchanged identity and input the read and write use the same key by
construction. This assumes completed writes, no eviction and deterministic
serialization. A remote model changing behind an unchanged identifier is
outside this guarantee. With no Web Crypto digest, this runtime path bypasses
provider-backed caching. Local webpages have a separate cache policy above.

The matrix uses three purposes, two explicit models, two credentials and two
temperatures with two calls per combination. It waits for asynchronous writes
before checking reuse. It does not establish coalescing of simultaneous calls.

## Memory and persistent cache ordering

The old set awaited a digest before updating memory. Starting a set, clearing,
then allowing the digest to finish restored the old entry. Memory updates now
run synchronously before the first await. Memory lookup compares the full
normalized tuple. IndexedDB retains the existing hashed key format.

Within one manager, clear increments an epoch and invalidates pending writers.
A pending read compares its captured epoch before updating memory or counters.
A writer can enqueue a put only while it owns the pending entry for its key.
There is no await between that check and creating the write transaction.
Therefore a pre-clear writer either already submitted its transaction ahead
of clear, or loses permission to submit. This assumes successful IndexedDB
transactions and no epoch overflow. Separate managers have independent memory
caches. An inference completing after clear can still initiate a new set.

LRU order follows by induction. A hit or put removes the existing key and
appends it as newest. Only an insertion can exceed capacity, by at most one,
so dropping the first key restores the bound for nonnegative integer capacity.
The expiry cleanup cursor rechecks the current value within its write
transaction to avoid deleting a fresh replacement based on an old read.

## Cue splitting feasibility and search bounds

With 23 characters, a preferred limit of 10, duration 2400 ms and minimum
1200 ms, the old fallback produced three durations 1200, 1200 and 0.
For positive integer millisecond inputs let D denote duration, m minimum
duration and k piece count. A split is allowed only when k ≤ floor(D/m).
At cut i the previous cut is at most end − (k − i + 1)m by induction,
starting with start ≤ end − km. Thus previous + m ≤ end − (k − i)m.
Picking within that closed interval maintains the invariant and reserves
at least m for the last piece. A single short cue retains its original span.
The character target is soft when duration or word boundaries conflict.

Cuts are visited by distance d from the ideal. With maximum applicable
bonus B, every remaining score is at most B − d. A strict inequality below
the incumbent permits stopping. Equal scores favor the smaller position.
Printable ASCII and basic Han runs have individual grapheme boundaries.
Other input uses Intl.Segmenter. The identifier guard also excludes adjacent
ASCII identifier characters.

All piece weights are positive, so rounded ideal times are nondecreasing.
The previous cut plus m also increases. Hence the maximum of that bound
and ideal minus 1200 cannot decrease. Each sorted onset discarded below it
is permanently ineligible. The first remaining onset wins exactly when it
is within both upper bounds. The timing property compares this with rescanning.

## Subtitle decision indices (067cf26 and ecbbfaa)

A line starting with two speaker markers previously retained the second.
Removing sound tags after stripping the prefix also exposed a leading marker
in "[Music] >> Hello". Cleanup now drops sound tags before consuming the
maximal leading sequence of recognized markers separated by spaces or tabs.
Case and underscore differences are normalized before comparing language
subtags. Chinese still requires a matching full language tag.

For a batch, let I list the original indices requiring translation in order.
Let B list positions within I whose first translations need repair. Both lists
are strictly increasing by construction, so their composition is injective.
Each repaired result j updates translations[B[j]] and therefore original
position I[B[j]]. Final failures put null there. Filtering and preservation
write only outside I. The cache callback receives the ordered translation
subset with rejected slots null. The tests enumerate all 27 assignments of
success, repair and rejection to three positions among filtered and preserved
neighbors. They assume positional provider responses.

A provider message with a newline between "guardrails" and "were" was treated
as an outage. The matcher now accepts whitespace runs. This is a textual
heuristic. A provider quoting that message in an unrelated error can still
trigger the same classification.

## Cancellation ownership

Previously a second pending request with the same sender and request ID
overwrote the first controller. Cancelling then reached only the second
request, leaving the first free to contact the provider.

For browser-provided integer tab and frame IDs, string document IDs and
nonempty string request IDs, serializing the tuple preserves component
boundaries. Missing sender fields share the corresponding null slot.
Registration checks and inserts synchronously before any await. Only an
absent key can acquire a controller, and only that owner's finally removes it.
Induction over registration, cancellation and settlement gives at most one
live owner per key. Duplicate registrations return INVALID_MESSAGE. The
same ID can be reused after settlement. This does not distinguish a late
cancel sent after reuse, so callers should continue generating fresh IDs.

## Settings ordering

Two saves could read the same base, then separately write a changed model
and a changed temperature. The last write lost the other change. A concurrent
reset could also be undone by a late save. Exporting immediately after a save
could return the pre-save snapshot.

Within one background worker each save, import, export and reset appends an
operation to a promise chain. The initial tail is fulfilled. The successor
starts only after the previous operation settles, because the tail is assigned
synchronously before the next registration. Both settlement branches resolve
the new tail, while the caller receives the original success or rejection.
Induction gives submission order and recovery after a failed write. A patch
uses the preceding stored values as sanitization defaults. No second nested
object merge is required. The six permutations of three independent patches
yield the same settings and local credentials.

This does not give cross-device ordering, atomicity across sync and local
storage, or a guarantee that direct reads wait for outstanding writes.
Export omits dedicated credential fields. It does not redact arbitrary
secrets entered into free-text prompts, URLs or custom JSON.

## Theme startup and sidebar focus (5ee3d1c)

Both the early classic script and the imported module used to start a storage
read. If a user selected light while the reads were outstanding, an older
dark value could win. In one page, assuming non-reentrant script execution,
the first bootstrap stores its promise before any later script runs. Later
calls return that promise. An explicit selection records its mode on the
same window before changing the root. The storage continuation applies its
result only when no mode has been selected. A media-query event resolves the
current mode anew, so light and dark remain fixed while system follows the OS.
The property harness covers both script copies, delayed reads and OS changes.

With n positive tabs in document order and one panel per distinct ID, forward
and backward arrows apply +1 and -1 modulo n. Their composition is identity.
Home and End select 0 and n-1. The switch loop assigns selected and focusable
state only to the matching ID, hiding all other panels. Tests cover all 36
key and origin pairs for the six-tab sidebar.

### Shared batch partition and queue progress

For finite positive integer limits and nonnegative UTF-16 lengths, let n be
the item count. Initially the output covers the empty prefix. Each iteration
emits exactly [start,end), with start < end <= n, and sets start to end.
Thus n - start strictly decreases and slices concatenate to the original
sequence. Only the first item can exceed the length budget. Each extension
checks both limits, and stopping at the first violation gives the longest
admissible prefix because lengths are nonnegative. Only start = 0 uses
the first limits.

Counterexample to unconditional worker progress in the old queue:
Math.max(1, NaN) yields NaN and Array.from converts that length to zero.
The scheduler returned empty strings and the page processed only its
synchronous first batch. For integer pending p > 0 the new finite fallback,
floor and clamp give 1 <= workers <= p. With settling tasks and no error
or cancellation, each synchronous cursor increment claims a unique batch
before awaiting, so finite remaining work drains.

### Timed text (167f88c)

Before the change, XML dur before start was silently ignored, decimal
&#128512; was truncated to one UTF-16 code unit, and a null JSON3 event
prevented subsequent events from being read. Decoding before tag removal
also erased escaped literal angle-bracket text.

For every emitted segment, the start comparison rejects NaN, infinities,
negative values and values above MAX_SAFE_INTEGER. A supplied end is
accepted only when strictly larger and within the same bound. The XML
fallback adds exactly 2000 to an integer no larger than MAX_SAFE_INTEGER
minus 2000. Otherwise the end is omitted. Subtraction of two accepted
starts cannot overflow, so sorting orders segments by nondecreasing
start. This does not imply non-overlap or a known end for every event.
The XML recognizer targets YouTube text and p records, not arbitrary XML.

### ASR merge (167f88c)

For chronological, finite inputs, removing whitespace-only segments is
observationally neutral. They exit the iteration before any state update.
Inductively, concatenating the emitted source arrays and pending array
gives precisely the nonblank prefix in order. A flush transfers ownership
of the pending array and replaces it, so later appends cannot mutate
earlier output. After every append latestEnd is the maximum valid end
since the last flush, by the max recurrence with negative infinity as
identity. Thus [0,1000) followed by [200,300) no longer shortens a
terminal sentence to 300 ms. An explicit next sentence boundary can
still truncate coverage. Disjointness is false because the minimum 200 ms
display rule overlaps a second sentence beginning 100 ms after the first.
The 30-word limit also admits an oversized indivisible segment.

### Online subtitle windows

For an immutable start-sorted array of merged sentences with end >= start,
prefixEnds[i] is the maximum end through i, by induction on the running
maximum. Every index before the lower bound for window start has expired.
Equality is retained because a point cue at the left edge belongs to
the window. Once a start reaches the right edge, all later starts are
excluded. Checking the remaining candidates individually therefore gives
the same ordered subset as a full scan, including nested intervals.
Index construction is linear. Query cost is logarithmic plus the number
of candidates, which can be linear when one earlier interval spans the
track. This says nothing about display cue deduplication cost.

A successful response with three absent translations and one intentional
empty used to mark all four complete. A window can now complete only if
each pending index was intentionally empty or had a nonblank translation.
The regression exhausts eight availability masks for three non-empty
positions. An old generation finishing after a reset cannot release a
new generation's same-numbered window because cleanup checks generation.

### Display membership

Under the same immutable, append-only cue contract as displayCueWindow,
the ID set contains exactly the IDs of processed cues. For each finite
start and source string, map presence means some cue has that pair and
its value is true iff at least one matching cue lacks an ID. Induction
starts with empty collections. An anonymous insertion sets true, while
an identified insertion can only create false or preserve the old value.
The first colon unambiguously separates the numeric timestamp from the
source string. Queries without IDs therefore match any pair. Queries
with IDs match an equal ID anywhere or an anonymous pair, exactly the
original existential predicate. In-place editing at constant length
would invalidate the index. Session resets replace the array.

Five-run median for alternating ID and anonymous insertions including
index construction was 0.84 to 0.32 ms for 1,000 and 268.00 to 5.82 ms
for 20,000. Extra storage is linear in distinct pairs and IDs.

The forward fast path maintains the maximum start over the ID-indexed
prefix by taking a maximum on every append, including out-of-order rows.
After checking ID equality, a strictly later query cannot match a pair.
Equality must fall through. The pair map covers only the prefix through
its own cursor and catches up before every pair lookup. Each cursor
advances at most once per cue. The first backward lookup can therefore
cost linear time even though total indexing work stays linear. Checking
the maximum before ID equality would incorrectly admit a repeated ID
with a later timestamp.

### Subtitle mode transitions

Counterexample: start window 2, disable subtitles, then enable them before
its response arrives. The old generation's cleanup correctly refuses to
release a newer lock, but the old lock used to survive disable forever.
Switching to native captions also used to clear results without changing
generation, allowing an older successful response to append translated cues.

For distinct representable generation counters, invalidation synchronously
increments the counter and clears all pending locks before stopping workers.
A previous online request therefore fails its generation check both before
appending and before releasing a lock. Disabling retains completed windows
and cues for reactivation. Track changes, settings changes and caption
replacement discard them. Tests cover the keyboard disable, native
passthrough and OpenCC-only branches and a delayed old-generation reply.

### Prefetch generation ownership

Previously, starting generation 2 while generation 1 waited for settings
returned early because both shared one busy flag. Generation 1 could then
apply stale settings. With strictly increasing generations, claiming the
current generation before the first await prevents duplicate starts in that
generation. A newer generation can overwrite the owner immediately.
An older completion cannot release that owner because the finalizer
compares generations. A settings reply is applied only while active in
its original generation. The executable regression enumerates all six
permutations of three successful replies after three starts, including
duplicate triggers before and between replies. It does not assume a bound
on real request latency or prove termination for a never-settling request.

### Concurrent online windows

With windows [0,30000) and [30000,60000), both used to submit a
[29000,31000) sentence when the second window opened before the first
response. For non-reentrant runtime messaging, the synchronous portion
of each window now registers its own batch for each missing generation,
start and text tuple before yielding. A subsequent window either observes
a completed key, joins the registered job, or owns a new attempt after
cleanup. Only the owner submits a sentence. Registrations refer to the
batch alone, never to a window waiting on other batches, so they cannot
form a wait cycle. On settlement each window checks its own required
keys. Failed positions stay eligible for a later attempt. Generation
prefixes prevent stale cleanup from deleting a new attempt after reset.
The regression checks both window orders, both response orders and both
success and omission of the shared position, including concurrent retries.

### Inline marker boundaries (66b09a3)

For the flat marker stream emitted by the DOM extractor, a standalone
CODE token followed by a wrapped link formerly consumed the link's end
marker. The shared matcher now stops the inner span before any marker
and accepts a closing marker only for the same numeric ID. Thus an
unpaired opener consumes only itself. Each iteration copies the intervening
text once, then advances past the matched token. The trailing slice covers
the remaining suffix. The regression checks 16 code/link combinations
in three orders, including links wrapping strong and emphasis elements.
This argument excludes literal reserved marker sequences in source text.
