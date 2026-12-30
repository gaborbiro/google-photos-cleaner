package dev.photocleaner.features.shared.duplicates

import dev.photocleaner.features.shared.duplicates.model.DuplicateGroup
import dev.photocleaner.features.shared.duplicates.model.DuplicateGroupsResult
import dev.photocleaner.features.shared.duplicates.model.GroupingSettings
import dev.photocleaner.features.shared.duplicates.model.GroupsBlocked
import dev.photocleaner.features.shared.duplicates.model.MemberRole
import dev.photocleaner.features.shared.protection.model.Eligibility
import dev.photocleaner.repositories.inventory.domain.StoredMediaType
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class DuplicateGrouperTest {

    private fun groups(specs: List<Spec>, settings: GroupingSettings = GroupingSettings()): DuplicateGroupsResult =
        DuplicateGrouper.build(classification(specs), analyses(specs), settings)

    @Test
    fun a_burst_becomes_one_group_with_the_sharpest_photo_as_keeper() {
        val group = groups(listOf(
            Spec("a", 1_000, 0.0, sharpness = 50.0),
            Spec("b", 3_000, 5.0, sharpness = 400.0),
            Spec("c", 5_000, 10.0, sharpness = 60.0),
            Spec("other", 7_000, 80.0),
        )).groups.single()
        assertEquals("b", group.keeper.photo.item.mediaKey)
        assertEquals(setOf("a", "c"), group.members.filter { it.role == MemberRole.PROPOSED }.map { it.photo.item.mediaKey }.toSet())
        assertTrue(group.members.single { it.photo.item.mediaKey == "a" }.reasons.any { it.startsWith("Blurrier") })
        assertTrue(group.keeper.reasons.contains("Sharpest"))
    }

    @Test
    fun a_run_of_shots_is_one_group_where_every_photo_to_trash_matches_a_keeper_directly() {
        // a-b-c-d each 20° apart: neighbours match (cos 20° = 0.94), a and d do not.
        val result = groups(listOf(Spec("a", 1_000, 0.0), Spec("b", 2_000, 20.0), Spec("c", 3_000, 40.0), Spec("d", 4_000, 60.0)))
        val group = result.groups.single()
        assertEquals(listOf("a", "b", "c", "d"), group.members.map { it.photo.item.mediaKey }.sorted())
        assertTrue(group.keepers.size >= 2, "a and d are not similar, so one keeper can't stand for both")
        assertMatchTheirKeepers(group, mapOf("a" to unit(0.0), "b" to unit(20.0), "c" to unit(40.0), "d" to unit(60.0)))
    }

    /** What makes a proposal safe: the keeper it names is kept in the same group, and similar to it directly. */
    private fun assertMatchTheirKeepers(group: DuplicateGroup, vectors: Map<String, FloatArray>, what: String = "") {
        val keepers = group.keepers.map { it.photo.item.mediaKey }.toSet()
        group.members.filter { it.role != MemberRole.KEEPER }.forEach { m ->
            assertTrue(m.keeperKey in keepers, "$what: its keeper is not among the group's")
            val score = Vectors.cosine(vectors.getValue(m.keeperKey!!), vectors.getValue(m.photo.item.mediaKey))
            assertTrue(score >= 0.925, "$what: below the threshold to its keeper")
            assertEquals(score, m.similarity, 1e-6, "$what: the similarity shown is to its keeper")
        }
    }

    @Test
    fun a_burst_of_any_size_is_one_group_with_one_keeper() {
        // 40 shots in 80 seconds: split into several groups while a group held at most 12.
        val group = groups((0 until 40).map { Spec("p$it", it * 2_000L, 0.0) }).groups.single()
        assertEquals(40, group.members.size)
        assertEquals(1, group.keepers.size)
    }

    @Test
    fun similar_shots_that_keep_coming_are_one_group_though_the_first_and_last_are_minutes_apart() {
        // One screenshot of a game every 90 seconds for 15 minutes.
        val specs = (0..10).map { Spec("p$it", it * 90_000L, 0.0) }
        val group = withScreenshots(specs, specs.map { it.key }.toSet())
        assertEquals(11, group.members.size)
        assertEquals("p10", group.keepers.single().photo.item.mediaKey)
    }

    @Test
    fun a_pause_in_the_shots_starts_another_group() {
        val specs = listOf(0L, 60_000L, 300_000L, 360_000L).mapIndexed { i, at -> Spec("p$i", at, 0.0) }
        assertEquals(listOf(setOf("p2", "p3"), setOf("p0", "p1")), groups(specs).groups.map { g -> g.members.map { it.photo.item.mediaKey }.toSet() })
    }

    @Test
    fun a_photo_that_only_matched_one_going_to_the_trash_is_kept_and_says_so() {
        // b is the sharpest: a and c go; d matches only c.
        val group = groups(listOf(
            Spec("a", 1_000, 0.0), Spec("b", 2_000, 20.0, sharpness = 900.0), Spec("c", 3_000, 40.0), Spec("d", 4_000, 60.0),
        )).groups.single()
        assertEquals(listOf("b", "d"), group.keepers.map { it.photo.item.mediaKey })
        assertEquals(listOf("Different enough from the others"), group.keepers.last().reasons)
        assertEquals(setOf("a", "c"), group.defaultSelection())
    }

    @Test
    fun a_protected_photo_is_kept_as_reference_keeper_and_never_proposed() {
        val group = groups(listOf(Spec("fav", 1_000, 0.0, favourite = true, sharpness = 10.0), Spec("x", 2_000, 3.0, sharpness = 900.0))).groups.single()
        assertEquals("fav", group.keeper.photo.item.mediaKey)
        assertEquals(Eligibility.PROTECTED, group.keeper.photo.eligibility)
        assertEquals(MemberRole.PROPOSED, group.members.single { it.photo.item.mediaKey == "x" }.role)
        assertTrue(group.keeper.reasons.single { it.startsWith("Protected") }.contains("favourite"))
    }

    @Test
    fun groups_with_nothing_eligible_to_propose_are_dropped() {
        assertEquals(emptyList(), groups(listOf(Spec("fav", 1_000, 0.0, favourite = true), Spec("unknown", 2_000, 2.0, archived = null))).groups)
    }

    @Test
    fun identical_photos_taken_more_than_two_minutes_apart_are_not_compared() {
        assertEquals(emptyList(), groups(listOf(Spec("a", 0, 0.0), Spec("b", 180_000, 0.0))).groups)
    }

    @Test
    fun the_later_edited_copy_of_the_same_instant_is_kept_over_a_larger_original() {
        val group = groups(listOf(
            Spec("original", 1_000, 0.0, width = 4000, height = 3000, uploadedAtMs = 1_000, sharpness = 300.0),
            Spec("crop", 1_000, 2.0, width = 2000, height = 1500, uploadedAtMs = 3_600_000, sharpness = 200.0),
        )).groups.single()
        assertEquals("crop", group.keeper.photo.item.mediaKey)
        assertTrue(group.members.single { it.role == MemberRole.PROPOSED }.reasons.contains("Original of the edited copy being kept"))
    }

    @Test
    fun a_measure_equal_for_all_favours_none_of_them() {
        // The same size, as in every burst: the newest once won on resolution over the sharpest.
        val group = groups(listOf(
            Spec("oldest", 1_000, 0.0, sharpness = 400.0),
            Spec("middle", 2_000, 1.0, sharpness = 100.0),
            Spec("newest", 3_000, 2.0, sharpness = 300.0),
        )).groups.single()
        assertEquals("oldest", group.keeper.photo.item.mediaKey)
        assertEquals(listOf("Sharpest"), group.keeper.reasons)
    }

    @Test
    fun of_photos_measuring_the_same_the_newest_is_kept_and_claims_no_advantage() {
        val group = groups(listOf(Spec("a", 1_000, 0.0), Spec("b", 2_000, 1.0))).groups.single()
        assertEquals("b", group.keeper.photo.item.mediaKey)
        assertEquals(listOf("Same quality, newest kept"), group.keeper.reasons)
        assertEquals(emptyList(), group.members.single { it.role == MemberRole.PROPOSED }.reasons)
    }

    private val screens = listOf(
        Spec("busy", 1_000, 0.0, sharpness = 900.0),
        Spec("plain", 2_000, 1.0, sharpness = 100.0),
        Spec("newest", 3_000, 2.0, sharpness = 300.0),
    )

    private fun withScreenshots(specs: List<Spec>, screenshots: Set<String>, kept: Set<String> = emptySet()) =
        DuplicateGrouper.build(classification(specs, kept = kept), analyses(specs), GroupingSettings(), screenshots).groups.single()

    @Test
    fun of_equally_large_screenshots_the_newest_is_kept_and_none_is_called_blurry() {
        val group = withScreenshots(screens, setOf("busy", "plain", "newest"))
        assertEquals("newest", group.keeper.photo.item.mediaKey)
        assertEquals(listOf("Same quality, newest kept"), group.keeper.reasons)
        assertTrue(group.members.filter { it.role == MemberRole.PROPOSED }.all { it.reasons.isEmpty() })
    }

    @Test
    fun a_larger_screenshot_is_kept_over_a_newer_one() {
        val group = withScreenshots(screens.map { if (it.key == "plain") it else it.copy(width = 2000, height = 1500) }, setOf("busy", "plain", "newest"))
        assertEquals("plain", group.keeper.photo.item.mediaKey)
        assertEquals(listOf("Highest resolution"), group.keeper.reasons)
    }

    @Test
    fun a_photo_is_kept_over_a_screenshot_of_it_whatever_they_measure() {
        val group = withScreenshots(screens.take(2), setOf("busy"))
        assertEquals("plain", group.keeper.photo.item.mediaKey)
        assertEquals(listOf("A photo, not a screenshot"), group.keeper.reasons)
        assertEquals(emptyList(), group.members.single { it.role == MemberRole.PROPOSED }.reasons)
    }

    @Test
    fun a_protected_screenshot_stays_the_keeper_and_is_never_proposed() {
        val group = withScreenshots(screens, setOf("busy", "plain", "newest"), kept = setOf("busy"))
        assertEquals("busy", group.keeper.photo.item.mediaKey)
        assertEquals(listOf("Protected: kept by you"), group.keeper.reasons)
        assertEquals(setOf("plain", "newest"), group.members.filter { it.role == MemberRole.PROPOSED }.map { it.photo.item.mediaKey }.toSet())
    }

    @Test
    fun the_reasons_give_numbers_as_the_desktop_printed_them() {
        val group = groups(listOf(Spec("big", 1_000, 0.0, sharpness = 300.0), Spec("small", 2_000, 10.0, width = 2000, height = 1500))).groups.single()
        val reasons = group.members.single { it.role == MemberRole.PROPOSED }.reasons
        assertTrue(reasons.contains("Lower resolution (3.0 MP vs 12.0 MP)"), reasons.toString())
        // How similar it is (98.5%, cos 10°) is shown once by the review, in words; the reasons don't repeat it.
        assertEquals(0.985, group.members.single { it.role == MemberRole.PROPOSED }.similarity, 0.0005)
        assertTrue(reasons.none { "similar" in it }, reasons.toString())
    }

    @Test
    fun no_group_can_be_built_from_a_missing_unfinished_or_old_scan() {
        val specs = listOf(Spec("a", 1_000, 0.0), Spec("b", 2_000, 1.0))
        assertEquals(GroupsBlocked.NOT_SCANNED, DuplicateGrouper.build(null, analyses(specs), GroupingSettings()).blocked)
        assertEquals(GroupsBlocked.SCAN_UNFINISHED, DuplicateGrouper.build(classification(specs, complete = false), analyses(specs), GroupingSettings()).blocked)
        val old = DuplicateGrouper.build(classification(specs, finishedAtMs = NOW - 25 * 3_600_000L), analyses(specs), GroupingSettings())
        assertEquals(GroupsBlocked.SCAN_STALE, old.blocked)
        assertEquals(emptyList(), old.groups)
    }

    @Test
    fun videos_are_not_compared_and_photos_not_analysed_yet_are_counted() {
        val specs = listOf(Spec("a", 1_000, 0.0), Spec("b", 2_000, 1.0), Spec("clip", 3_000, 0.0, mediaType = StoredMediaType.VIDEO))
        val result = DuplicateGrouper.build(classification(specs + Spec("new", 4_000, 0.5)), analyses(specs), GroupingSettings())
        assertEquals(2, result.photosCompared)
        assertEquals(1, result.photosWithoutEmbedding)
        assertEquals(2, result.comparedTakenAtMs.size)
        assertEquals(1, result.withoutEmbeddingTakenAtMs.size)
        assertEquals(setOf("a", "b"), result.groups.single().members.map { it.photo.item.mediaKey }.toSet())
    }

    @Test
    fun a_group_id_names_its_set_of_photos_whatever_their_order() {
        val result = groups(listOf(Spec("a", 1_000, 0.0), Spec("b", 2_000, 1.0)))
        val id = result.groups.single().id
        assertEquals(24, id.length)
        assertTrue(id.all { it in "0123456789abcdef" })
        // SHA-256 of "a|b" (the sorted keys), first 12 bytes.
        assertEquals("0eab8a0a3380abf4c7d1fb0b", id)
    }

    @Test
    fun groups_come_newest_moment_first() {
        val result = groups(listOf(Spec("a", 1_000, 0.0), Spec("b", 2_000, 1.0), Spec("c", 900_000, 50.0), Spec("d", 901_000, 51.0)))
        assertEquals(listOf(setOf("c", "d"), setOf("a", "b")), result.groups.map { g -> g.members.map { it.photo.item.mediaKey }.toSet() })
    }

    @Test
    fun random_libraries_never_propose_a_protected_or_unknown_photo() {
        var groupsChecked = 0
        repeat(40) { seed ->
            val random = Random(seed)
            val specs = (0 until 60).map { i ->
                Spec(
                    key = "s$seed-$i",
                    takenAtMs = i * random.nextLong(1_000, 40_000),
                    angleDeg = (i / 4) * 30.0 + random.nextDouble(0.0, 15.0),
                    favourite = random.nextInt(6) == 0,
                    archived = if (random.nextInt(8) == 0) null else false,
                    sharpness = random.nextDouble(1.0, 500.0),
                    width = 1,
                    height = 1,
                )
            }
            val result = groups(specs)
            assertNull(result.blocked)
            val vectors = specs.associate { it.key to unit(it.angleDeg) }
            val seen = mutableSetOf<String>()
            result.groups.forEach { group ->
                groupsChecked++
                assertMatchTheirKeepers(group, vectors, "seed $seed")
                group.members.forEach { member ->
                    assertTrue(seen.add(member.photo.item.mediaKey), "seed $seed: photo in two groups")
                    if (member.role == MemberRole.PROPOSED) assertEquals(Eligibility.ELIGIBLE, member.photo.eligibility, "seed $seed")
                }
                val times = group.members.map { it.photo.item.takenAtMs }.sorted()
                assertTrue(times.zipWithNext().all { (a, b) -> b - a <= 120_000 }, "seed $seed: a pause within a run")
                assertTrue(group.members.any { it.role == MemberRole.PROPOSED }, "seed $seed: group without proposals")
            }
        }
        assertTrue(groupsChecked > 0, "the safety checks must exercise actual groups")
    }
}
