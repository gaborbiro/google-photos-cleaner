package dev.photocleaner.features.shared.duplicates

import dev.photocleaner.features.shared.duplicates.model.FaceFacts
import dev.photocleaner.features.shared.duplicates.model.FaceSighting
import dev.photocleaner.features.shared.duplicates.model.PhotoFacts
import kotlin.math.abs

/**
 * The faces in a group of near-duplicates, for choosing its keeper (the user, 2026-12-18): a photo where someone has
 * turned away, is hidden, or is cut off at the edge is a poor keeper when another photo of the moment has everyone
 * facing the camera. Only clear differences count: a group whose faces don't settle it is decided by quality as before.
 *
 * People aren't followed from photo to photo (a burst's camera may move): a photo is judged by its own faces, and by
 * how many it has against the number most of the group's photos have. A person who turns away or is hidden is mostly
 * not found at all, so a photo with fewer faces than usual has lost someone.
 */
internal object KeeperFaces {
    /** Faces count in a group only when its biggest is at least this share of the photo's width: not a crowd far away. */
    const val MIN_FACE_WIDTH = 0.04

    /** Of a group's faces, those at least this share of its biggest one's width: its people, not passers-by behind them. */
    const val PEOPLE_SHARE = 0.5

    /** A face turned at most this much faces the camera ([FaceFacts.turn]). */
    const val FACING = 0.2

    /** A face turned at least this much has turned away: about half-way to profile. */
    const val TURNED_AWAY = 0.35

    /** A face with at most this share outside the photo is whole; with at least [CUT_OFF], it is cut off. */
    const val WHOLE = 0.05
    const val CUT_OFF = 0.25

    enum class Issue { TURNED_AWAY, MISSING, CUT_OFF }

    enum class Verdict {
        /** Everyone the group has is there, facing the camera, none cut off. */
        GOOD,

        /** Neither good nor poor: a head a little turned, a face a little cut. */
        FAIR,

        /** Someone turned away, missing or cut off ([Check.issues]). */
        POOR,

        /** Its faces haven't been looked for yet. */
        UNKNOWN,
    }

    class Check(val verdict: Verdict, val issues: Set<Issue>)

    /** How the faces of one group's [photos] compare, in their order; null when faces don't count in the group. */
    class Group(val checks: List<Check>, /** How many people most of its photos have. */ val usual: Int) {
        /** The photos that may be its keeper: without the poor ones when another is good, else all of them. */
        fun eligibleForKeeper(): List<Int> {
            val all = checks.indices.toList()
            val good = checks.any { it.verdict == Verdict.GOOD }
            val poor = checks.any { it.verdict == Verdict.POOR }
            return if (good && poor) all.filter { checks[it].verdict != Verdict.POOR } else all
        }

        /** The faces chose the keeper over others: it is good, and at least one other photo is poor. */
        fun decided(keeper: Int): Boolean = checks[keeper].verdict == Verdict.GOOD && checks.any { it.verdict == Verdict.POOR }
    }

    fun group(photos: List<PhotoFacts>): Group? {
        val looked = photos.filter { it.faces != null }
        if (looked.size < 2) return null
        val biggest = looked.flatMap { it.faces!! }.maxOfOrNull { it.width } ?: return null
        if (biggest < MIN_FACE_WIDTH) return null
        fun people(photo: PhotoFacts) = photo.faces!!.filter { it.width >= biggest * PEOPLE_SHARE }
        // The usual number of people: the most common among the photos looked at, the larger one on a tie.
        val usual = looked.map { people(it).size }.groupingBy { it }.eachCount().entries.maxWith(compareBy({ it.value }, { it.key })).key
        val checks = photos.map { photo ->
            if (photo.faces == null) return@map Check(Verdict.UNKNOWN, emptySet())
            val faces = people(photo)
            val issues = buildSet {
                if (faces.size < usual) add(Issue.MISSING)
                if (faces.any { it.turn >= TURNED_AWAY }) add(Issue.TURNED_AWAY)
                if (faces.any { it.cut >= CUT_OFF }) add(Issue.CUT_OFF)
            }
            val verdict = when {
                issues.isNotEmpty() -> Verdict.POOR
                faces.all { it.turn <= FACING && it.cut <= WHOLE } -> Verdict.GOOD
                else -> Verdict.FAIR
            }
            Check(verdict, issues)
        }
        return Group(checks, usual)
    }

    /** What the keeper choice reads of [sightings], in a photo [width] × [height] (its marks are in its proportions). */
    fun facts(sightings: List<FaceSighting>, width: Int?, height: Int?): List<FaceFacts> {
        // The marks are shares of the width and of the height: in heights both ways, a turn reads the same in any shape.
        val aspect = if (width != null && height != null && width > 0 && height > 0) width.toDouble() / height else 1.0
        return sightings.map { FaceFacts(width = it.w, cut = it.cut, turn = turn(it.marks, aspect)) }
    }

    /** [FaceFacts.turn] from a face's [marks]; eyes found on top of each other say nothing, so it counts as turned away. */
    fun turn(marks: DoubleArray, aspect: Double): Double {
        val (rightX, rightY) = marks[0] * aspect to marks[1]
        val (leftX, leftY) = marks[2] * aspect to marks[3]
        val (noseX, noseY) = marks[4] * aspect to marks[5]
        val (eyesX, eyesY) = leftX - rightX to leftY - rightY
        val apart = eyesX * eyesX + eyesY * eyesY
        if (apart < 1e-12) return 1.0
        val (midX, midY) = (rightX + leftX) / 2 to (rightY + leftY) / 2
        return abs(((noseX - midX) * eyesX + (noseY - midY) * eyesY) / apart)
    }

    /** The keeper's reason, when the faces chose it: one face, or several. */
    fun keeperReason(usual: Int): String = if (usual <= 1) "Facing the camera" else "Everyone facing the camera"

    /** Why a poor photo is a worse keeper than a good one, in [Issue] order. */
    fun reasons(issues: Set<Issue>, usual: Int): List<String> = Issue.entries.filter { it in issues }.map {
        when (it) {
            Issue.TURNED_AWAY -> if (usual <= 1) "Turned away from the camera" else "Someone is turned away"
            Issue.MISSING -> if (usual <= 1) "No face found: turned away or hidden" else "Fewer faces found: someone turned away or hidden"
            Issue.CUT_OFF -> if (usual <= 1) "Face cut off at the edge" else "A face is cut off at the edge"
        }
    }
}
