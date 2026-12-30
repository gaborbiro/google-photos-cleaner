package dev.photocleaner.features.shared.duplicates

import dev.photocleaner.features.shared.duplicates.model.DuplicateGroup
import dev.photocleaner.features.shared.duplicates.model.DuplicateGroupsResult
import dev.photocleaner.features.shared.duplicates.model.GroupMember
import dev.photocleaner.features.shared.duplicates.model.GroupingSettings
import dev.photocleaner.features.shared.duplicates.model.GroupsBlocked
import dev.photocleaner.features.shared.duplicates.model.MemberRole
import dev.photocleaner.features.shared.duplicates.model.PhotoAnalysis
import dev.photocleaner.features.shared.duplicates.model.PhotoFacts
import dev.photocleaner.features.shared.protection.model.Eligibility
import dev.photocleaner.features.shared.protection.model.InventoryClassification
import dev.photocleaner.features.shared.protection.model.ProtectionReason
import dev.photocleaner.repositories.inventory.domain.StoredMediaType
import kotlin.math.abs

/**
 * Builds duplicate groups from a classified library scan and the photos' analyses.
 *
 * - A group is one run of similar shots, however long: each similar to another of the run taken within
 *   [GroupingSettings.windowMs] of it. It may hold photos that differ (its first and its last), so it has as many
 *   keepers as it takes: every photo proposed for the trash is similar to a keeper directly, never only through others.
 * - Protected and unknown photos can be keepers or references, never trash proposals.
 * - Groups without an eligible photo to propose are dropped.
 */
object DuplicateGrouper {

    /**
     * [classification] is null before any scan; [analyses] are keyed by media key; [screenshots] are the media keys in
     * Google's own screenshots album, empty when the scan couldn't read it (they are then compared as photos).
     */
    fun build(
        classification: InventoryClassification?,
        analyses: Map<String, PhotoAnalysis>,
        settings: GroupingSettings,
        screenshots: Set<String> = emptySet(),
    ): DuplicateGroupsResult {
        fun blocked(reason: GroupsBlocked) = DuplicateGroupsResult(reason, emptyList(), 0, 0, emptyList(), emptyList(), null, settings)
        classification ?: return blocked(GroupsBlocked.NOT_SCANNED)
        val coverage = classification.report.coverage
        when {
            !coverage.isComplete -> return blocked(GroupsBlocked.SCAN_UNFINISHED)
            coverage.isStale -> return blocked(GroupsBlocked.SCAN_STALE)
        }
        val photos = classification.items.filter { it.item.mediaType == StoredMediaType.PHOTO }
        val candidates = photos.mapNotNull { classified ->
            val analysis = analyses[classified.item.mediaKey] ?: return@mapNotNull null
            val width = analysis.width ?: classified.item.width
            val height = analysis.height ?: classified.item.height
            Candidate(
                facts = PhotoFacts(
                    item = classified.item,
                    eligibility = classified.eligibility,
                    protectionReasons = classified.protectionReasons,
                    sharpness = analysis.sharpness,
                    clipped = analysis.clipped,
                    pixels = if (width != null && height != null) width.toLong() * height else null,
                    uploadedAtMs = analysis.uploadedAtMs,
                    isScreenshot = classified.item.mediaKey in screenshots,
                ),
                vector = analysis.vector,
            )
        }.sortedBy { it.facts.item.takenAtMs }
        return DuplicateGroupsResult(
            blocked = null,
            groups = Grouping(candidates, settings).groups().sortedByDescending { it.takenAtMs },
            photosCompared = candidates.size,
            photosWithoutEmbedding = photos.size - candidates.size,
            comparedTakenAtMs = candidates.map { it.facts.item.takenAtMs },
            withoutEmbeddingTakenAtMs = photos.filter { it.item.mediaKey !in analyses }.map { it.item.takenAtMs },
            analysedAtMs = photos.mapNotNull { analyses[it.item.mediaKey]?.analysedAtMs }.maxOrNull(),
            settings = settings,
        )
    }

    private class Candidate(val facts: PhotoFacts, val vector: FloatArray)

    private class Grouping(private val candidates: List<Candidate>, private val settings: GroupingSettings) {
        private val similar = HashMap<Int, MutableMap<Int, Double>>()

        private fun score(a: Int, b: Int): Double? = similar[a]?.get(b)

        fun groups(): List<DuplicateGroup> {
            // Similar pairs within the time window, and their connected components.
            val parent = IntArray(candidates.size) { it }
            fun root(i: Int): Int {
                var r = i
                while (parent[r] != r) r = parent[r]
                var c = i
                while (parent[c] != r) {
                    val next = parent[c]
                    parent[c] = r
                    c = next
                }
                return r
            }
            for (i in candidates.indices) {
                var j = i + 1
                while (j < candidates.size && candidates[j].facts.item.takenAtMs - candidates[i].facts.item.takenAtMs <= settings.windowMs) {
                    val score = Vectors.cosine(candidates[i].vector, candidates[j].vector)
                    if (score >= settings.threshold) {
                        similar.getOrPut(i) { mutableMapOf() }[j] = score
                        similar.getOrPut(j) { mutableMapOf() }[i] = score
                        parent[root(i)] = root(j)
                    }
                    j++
                }
            }

            // Photos are visited oldest first, so ties are broken the same way on every platform.
            val groups = mutableListOf<DuplicateGroup>()
            similar.keys.sorted().groupBy(::root).values.forEach { component ->
                val remaining = component.toMutableSet()
                val kept = mutableListOf<Kept>()
                while (remaining.isNotEmpty()) {
                    // The photos left with a match among them first; then those that only matched photos already placed.
                    val connected = remaining.filter { node -> remaining.any { other -> other != node && score(node, other) != null } }
                    val keeper = chooseKeeper(connected.ifEmpty { remaining.toList() })
                    remaining -= keeper
                    // Within a run the time between them no longer matters: the shots in between tie them together.
                    val matches = remaining
                        .map { node -> node to (score(keeper, node) ?: Vectors.cosine(candidates[keeper].vector, candidates[node].vector)) }
                        .filter { it.second >= settings.threshold }
                        .sortedByDescending { it.second }
                    remaining -= matches.map { it.first }.toSet()
                    kept += Kept(candidates[keeper], matches.map { candidates[it.first] to it.second })
                }
                buildGroup(kept)?.let(groups::add)
            }
            return groups
        }

        /** A photo to keep, and the photos of its run similar to it, most similar first. */
        private inner class Kept(val keeper: Candidate, val matches: List<Pair<Candidate, Double>>)

        /**
         * Keeper preference: a protected photo (kept anyway), then an unknown one (also
         * kept anyway), then the latest edited copy of the same instant, then the best
         * quality. Ties go to the photo matching the most others, then to the newest.
         *
         * Of screenshots, the largest is kept, and of equally large ones the newest: nothing
         * else measured tells them apart. A photo is kept over a screenshot of it.
         */
        private fun chooseKeeper(nodes: List<Int>): Int {
            fun degree(n: Int) = nodes.count { it != n && score(n, it) != null }
            val protected = nodes.filter { candidates[it].facts.eligibility == Eligibility.PROTECTED }
            if (protected.isNotEmpty()) return protected.maxBy(::degree)
            val unknown = nodes.filter { candidates[it].facts.eligibility == Eligibility.UNKNOWN }
            if (unknown.isNotEmpty()) return unknown.maxBy(::degree)
            val edits = nodes.filter { n -> nodes.any { o -> o != n && isEditedCopyOf(candidates[n].facts, candidates[o].facts, score(n, o)) } }
            if (edits.isNotEmpty()) return edits.maxBy { candidates[it].facts.uploadedAtMs ?: 0 }
            val photos = nodes.filter { !candidates[it].facts.isScreenshot }
            if (photos.isEmpty()) {
                return nodes.maxWith(compareBy<Int> { candidates[it].facts.pixels ?: 0 }.thenBy { candidates[it].facts.item.takenAtMs }.thenBy(::degree))
            }
            val sharpnessRank = rank(photos) { candidates[it].facts.sharpness }
            val pixelRank = rank(photos) { (candidates[it].facts.pixels ?: 0).toDouble() }
            val exposureRank = rank(photos) { -candidates[it].facts.clipped }
            return photos.maxWith(compareBy<Int> { 0.5 * sharpnessRank.getValue(it) + 0.3 * pixelRank.getValue(it) + 0.2 * exposureRank.getValue(it) }.thenBy(::degree).thenBy { candidates[it].facts.item.takenAtMs })
        }

        private fun isEditedCopyOf(candidate: PhotoFacts, original: PhotoFacts, similarity: Double?): Boolean {
            val uploaded = candidate.uploadedAtMs ?: return false
            val originalUploaded = original.uploadedAtMs ?: return false
            return similarity != null && similarity >= settings.editedCopyMinSimilarity &&
                abs(candidate.item.takenAtMs - original.item.takenAtMs) <= settings.editedCopyMaxTakenGapMs &&
                uploaded - originalUploaded >= settings.editedCopyMinUploadGapMs
        }

        /**
         * 0.0 (worst) to 1.0 (best) within the group. Equal values share the middle of the places they take, so a
         * measure that is the same for every photo (the size, in a burst) favours none of them.
         */
        private fun rank(nodes: List<Int>, value: (Int) -> Double): Map<Int, Double> {
            if (nodes.size == 1) return mapOf(nodes.single() to 1.0)
            val values = nodes.associateWith(value)
            val sorted = values.values.sorted()
            return values.mapValues { (_, v) -> (sorted.indexOf(v) + sorted.lastIndexOf(v)) / 2.0 / (nodes.size - 1) }
        }

        /** The run as one group, each keeper followed by the photos similar to it; null when nothing in it can go. */
        private fun buildGroup(kept: List<Kept>): DuplicateGroup? {
            val all = kept.flatMap(::membersOf)
            if (all.none { it.role == MemberRole.PROPOSED }) return null
            val digest = Sha256.digest(all.map { it.photo.item.mediaKey }.sorted().joinToString("|").encodeToByteArray())
            return DuplicateGroup(
                id = digest.copyOf(12).hex(),
                members = all,
                takenAtMs = all.maxOf { it.photo.item.takenAtMs },
            )
        }

        private fun membersOf(kept: Kept): List<GroupMember> {
            val keeper = kept.keeper.facts
            val key = keeper.item.mediaKey
            return listOf(GroupMember(keeper, MemberRole.KEEPER, 1.0, keeperReasons(keeper, kept.matches.map { it.first.facts to it.second }), keeperKey = key)) +
                kept.matches.map { (candidate, similarity) ->
                    val f = candidate.facts
                    if (f.eligibility == Eligibility.ELIGIBLE) {
                        GroupMember(f, MemberRole.PROPOSED, similarity, deletionReasons(f, keeper, similarity), keeperKey = key)
                    } else {
                        GroupMember(f, MemberRole.REFERENCE, similarity, referenceReasons(f), keeperKey = key)
                    }
                }
        }

        private fun keeperReasons(keeper: PhotoFacts, matches: List<Pair<PhotoFacts, Double>>): List<String> = buildList {
            val others = matches.map { it.first }
            if (keeper.eligibility == Eligibility.PROTECTED) add(protectionText(keeper.protectionReasons))
            if (keeper.eligibility == Eligibility.UNKNOWN) add("Status unknown, so it is kept")
            if (matches.isEmpty()) {
                if (isEmpty()) add("Different enough from the others")
                return@buildList
            }
            if (matches.any { (other, similarity) -> isEditedCopyOf(keeper, other, similarity) }) add("Edited or cropped copy, uploaded later")
            // The best at something only when it isn't the same for all of them.
            val sharpnessCompared = if (keeper.isScreenshot) emptyList() else others.filter { !it.isScreenshot }
            if (sharpnessCompared.all { it.sharpness <= keeper.sharpness } && sharpnessCompared.any { it.sharpness < keeper.sharpness }) add("Sharpest")
            val pixels = keeper.pixels ?: 0
            if (others.all { (it.pixels ?: 0) <= pixels } && others.any { (it.pixels ?: 0) < pixels }) add("Highest resolution")
            if (isEmpty()) add(whenBestAtNothing(keeper, others))
        }

        private fun whenBestAtNothing(keeper: PhotoFacts, others: List<PhotoFacts>): String {
            val sameQuality = others.all {
                it.pixels == keeper.pixels && it.isScreenshot == keeper.isScreenshot &&
                    (it.isScreenshot || (it.sharpness == keeper.sharpness && it.clipped == keeper.clipped))
            }
            return when {
                !keeper.isScreenshot && others.all { it.isScreenshot } -> "A photo, not a screenshot"
                sameQuality && others.all { it.item.takenAtMs <= keeper.item.takenAtMs } -> "Same quality, newest kept"
                sameQuality -> "Same quality as the others"
                else -> "Best balance of sharpness, resolution and exposure"
            }
        }

        /** How similar it is to the keeper is not repeated here: the review shows that once, in words. */
        private fun deletionReasons(photo: PhotoFacts, keeper: PhotoFacts, similarity: Double): List<String> = buildList {
            if (isEditedCopyOf(keeper, photo, similarity)) add("Original of the edited copy being kept")
            val measured = !photo.isScreenshot && !keeper.isScreenshot
            if (measured && keeper.sharpness > 0 && photo.sharpness < keeper.sharpness * 0.7) add("Blurrier than the keeper")
            val pixels = photo.pixels
            val keeperPixels = keeper.pixels
            if (pixels != null && keeperPixels != null && pixels < keeperPixels * 0.8) {
                add("Lower resolution (${oneDecimal(pixels / 1e6)} MP vs ${oneDecimal(keeperPixels / 1e6)} MP)")
            }
            if (measured && photo.clipped > keeper.clipped + 0.05) add("More over- or under-exposed")
        }

        private fun referenceReasons(photo: PhotoFacts): List<String> = when (photo.eligibility) {
            Eligibility.PROTECTED -> listOf(protectionText(photo.protectionReasons))
            else -> listOf("Status unknown, so it is kept")
        }

        private fun protectionText(reasons: Set<ProtectionReason>): String = "Protected: " + reasons.sorted().joinToString(", ") {
            when (it) {
                ProtectionReason.FAVOURITE -> "favourite"
                ProtectionReason.IN_ALBUM -> "in an album"
                ProtectionReason.ARCHIVED -> "archived"
                ProtectionReason.KEPT_BY_YOU -> "kept by you"
            }
        }
    }
}
