package dev.photocleaner.features.shared.duplicates

import dev.photocleaner.features.shared.duplicates.model.DuplicateGroup
import dev.photocleaner.features.shared.duplicates.model.FaceSighting
import dev.photocleaner.features.shared.duplicates.model.GroupingSettings
import dev.photocleaner.features.shared.duplicates.model.MemberRole
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The keeper of a group of near-duplicates with people in it (KeeperFaces.kt; the user, 2026-12-18). */
class KeeperFacesTest {

    /**
     * A face [w] wide (a share of the photo's width) with its left edge at [x], its nose [turn] of the eyes' distance to
     * one side (0: facing the camera), [cut] of it outside the photo. The photos are 4000 × 3000, as Spec's are: the marks
     * are laid out in heights, then given in shares of the width, as the analysis gives them.
     */
    private fun face(x: Double = 0.4, w: Double = 0.1, turn: Double = 0.0, cut: Double = 0.0): FaceSighting {
        val aspect = 4.0 / 3.0
        val eyes = w * aspect * 0.4 // the eyes' distance apart, in heights
        val middle = (x + w / 2) * aspect
        val xs = doubleArrayOf(middle - eyes / 2, middle + eyes / 2, middle + turn * eyes, middle - eyes / 3, middle + eyes / 3).map { it / aspect }
        val ys = listOf(0.40, 0.40, 0.45, 0.50, 0.50)
        return FaceSighting(x, 0.35, w, 0.2, cut, xs.zip(ys).flatMap { (a, b) -> listOf(a, b) }.toDoubleArray())
    }

    private fun group(vararg specs: Spec): DuplicateGroup =
        DuplicateGrouper.build(classification(specs.toList()), analyses(specs.toList()), GroupingSettings()).groups.single()

    private fun DuplicateGroup.reasonsOf(key: String) = members.single { it.photo.item.mediaKey == key }.reasons

    @Test
    fun a_photo_facing_the_camera_is_kept_over_a_sharper_one_turned_away() {
        val g = group(
            Spec("turned", 1_000, 0.0, sharpness = 900.0, faces = listOf(face(turn = 0.5))),
            Spec("facing", 2_000, 2.0, sharpness = 300.0, faces = listOf(face())),
            Spec("blurry", 3_000, 4.0, sharpness = 100.0, faces = listOf(face(turn = 0.05))),
        )
        assertEquals("facing", g.keeper.photo.item.mediaKey)
        assertEquals("Facing the camera", g.keeper.reasons.first())
        assertEquals("Turned away from the camera", g.reasonsOf("turned").first())
        // Not turned away, only blurrier: no word about its face.
        assertEquals(listOf("Blurrier than the keeper"), g.reasonsOf("blurry"))
    }

    @Test
    fun a_photo_that_lost_someone_or_cut_a_face_off_is_not_the_keeper_of_a_group_photo() {
        val two = listOf(face(x = 0.2), face(x = 0.6))
        val g = group(
            Spec("one-hidden", 1_000, 0.0, sharpness = 900.0, faces = listOf(face(x = 0.2))),
            Spec("cut", 2_000, 1.0, sharpness = 800.0, faces = listOf(face(x = 0.2), face(x = 0.6, cut = 0.4))),
            Spec("everyone", 3_000, 2.0, sharpness = 200.0, faces = two),
            Spec("everyone-too", 4_000, 3.0, sharpness = 100.0, faces = two),
        )
        assertEquals("everyone", g.keeper.photo.item.mediaKey)
        assertEquals("Everyone facing the camera", g.keeper.reasons.first())
        assertEquals("Fewer faces found: someone turned away or hidden", g.reasonsOf("one-hidden").first())
        assertEquals("A face is cut off at the edge", g.reasonsOf("cut").first())
    }

    @Test
    fun small_differences_leave_it_to_quality() {
        // A head a little turned in each: neither is good, neither poor, so the sharper one is kept.
        val g = group(
            Spec("a", 1_000, 0.0, sharpness = 900.0, faces = listOf(face(turn = 0.3))),
            Spec("b", 2_000, 2.0, sharpness = 100.0, faces = listOf(face(turn = 0.0))),
        )
        assertEquals("a", g.keeper.photo.item.mediaKey)
        assertTrue(g.members.none { m -> m.reasons.any { "face" in it.lowercase() || "camera" in it } }, g.members.toString())
    }

    @Test
    fun when_no_photo_has_everyone_facing_the_camera_quality_decides() {
        val g = group(
            Spec("a", 1_000, 0.0, sharpness = 900.0, faces = listOf(face(turn = 0.6))),
            Spec("b", 2_000, 2.0, sharpness = 100.0, faces = listOf(face(turn = 0.3))),
        )
        assertEquals("a", g.keeper.photo.item.mediaKey)
        assertTrue(g.keeper.reasons.contains("Sharpest"))
    }

    @Test
    fun faces_far_away_and_passers_by_do_not_count() {
        // A crowd far away (2% of the width): faces don't count at all.
        val far = group(
            Spec("a", 1_000, 0.0, sharpness = 900.0, faces = listOf(face(w = 0.02, turn = 0.6))),
            Spec("b", 2_000, 2.0, sharpness = 100.0, faces = listOf(face(w = 0.02))),
        )
        assertEquals("a", far.keeper.photo.item.mediaKey)
        // Someone small behind the subject, turned away, in the sharper photo only: it is still kept.
        val behind = group(
            Spec("a", 1_000, 0.0, sharpness = 900.0, faces = listOf(face(w = 0.2), face(x = 0.8, w = 0.05, turn = 0.6))),
            Spec("b", 2_000, 2.0, sharpness = 100.0, faces = listOf(face(w = 0.2))),
        )
        assertEquals("a", behind.keeper.photo.item.mediaKey)
    }

    @Test
    fun the_usual_number_of_people_is_what_most_photos_have() {
        // Someone walks into one photo: it has more people than usual, which loses nobody; the others lose no one either.
        val g = group(
            Spec("walked-in", 1_000, 0.0, sharpness = 100.0, faces = listOf(face(x = 0.2), face(x = 0.6))),
            Spec("a", 2_000, 1.0, sharpness = 900.0, faces = listOf(face(x = 0.2))),
            Spec("b", 3_000, 2.0, sharpness = 500.0, faces = listOf(face(x = 0.2))),
        )
        assertEquals("a", g.keeper.photo.item.mediaKey)
        assertTrue(g.members.none { m -> m.reasons.any { "found" in it } }, g.members.toString())
    }

    @Test
    fun photos_whose_faces_are_not_looked_for_yet_are_judged_without_them() {
        val g = group(
            Spec("not-looked", 1_000, 0.0, sharpness = 900.0),
            Spec("facing", 2_000, 2.0, sharpness = 100.0, faces = listOf(face())),
        )
        assertEquals("not-looked", g.keeper.photo.item.mediaKey)
    }

    @Test
    fun protected_photos_and_edited_copies_still_come_first() {
        val favourite = group(
            Spec("fav", 1_000, 0.0, favourite = true, faces = listOf(face(turn = 0.6))),
            Spec("facing", 2_000, 2.0, faces = listOf(face())),
        )
        assertEquals("fav", favourite.keeper.photo.item.mediaKey)
        assertEquals(MemberRole.PROPOSED, favourite.members.single { it.photo.item.mediaKey == "facing" }.role)
        // The faces didn't choose it: the photo proposed says nothing of the keeper's face.
        assertTrue(favourite.reasonsOf("facing").none { "camera" in it })
        val edit = group(
            Spec("original", 1_000, 0.0, uploadedAtMs = 1_000, faces = listOf(face())),
            Spec("crop", 1_000, 2.0, uploadedAtMs = 3_600_000, faces = listOf(face(turn = 0.6))),
        )
        assertEquals("crop", edit.keeper.photo.item.mediaKey)
    }

    @Test
    fun a_turn_reads_the_same_in_a_tall_photo() {
        val marks = doubleArrayOf(0.45, 0.4, 0.55, 0.4, 0.55, 0.45, 0.46, 0.5, 0.54, 0.5)
        // In a square photo the nose is right under the left eye: half the eyes' distance off-centre.
        assertEquals(0.5, KeeperFaces.turn(marks, 1.0), 1e-9)
        // The same marks in any shape: only the lengths along the eyes' line change, so the share doesn't.
        assertEquals(0.5, KeeperFaces.turn(marks, 0.75), 1e-9)
        // Eyes on top of each other say nothing: counted as turned away.
        assertEquals(1.0, KeeperFaces.turn(doubleArrayOf(0.5, 0.4, 0.5, 0.4, 0.5, 0.45, 0.46, 0.5, 0.54, 0.5), 1.0))
    }
}
