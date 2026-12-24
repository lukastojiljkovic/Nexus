import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { buildExportArchive, type ExportArchive, type ExportArchiveInput, type ProfileData } from "./exportArchive.js";
import {
  INTERCHANGE_SCHEMA_VERSION,
  parseImportArchive,
  settleProfileReferences,
  type ImportArchiveInput,
  type ImportArchiveResult,
  type ImportMode,
} from "./importArchive.js";
import { FIRST_RANK, isRank, rankForInteger, rankSequence } from "../order/rank.js";
import { MAX_ID_LENGTH } from "../ids.js";

/** The test's own sha256 hex — mirrors the shape `main` injects, kept out of `@nexus/core`. */
function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/** A fresh, valid Yjs update: one paragraph holding `text`. Used wherever a test needs real (decodable) note/version bytes. */
function docSnapshot(text: string): Uint8Array {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment("default").push([paragraph]);
  const snapshot = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return snapshot;
}

/** One JSON object per line, matching `buildExportArchive`'s own NDJSON shape (empty input -> empty string). */
function ndjson(records: readonly Record<string, unknown>[]): string {
  if (records.length === 0) return "";
  return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

/** Converts a built archive into what a real caller would hand the reader: NDJSON/manifest text, `.ydoc` bytes, and the sets of blob names — content-addressed and private (ADR-057 §6) — actually on disk. Never `tables/*.csv` or the Markdown mirrors, which this module never reads. */
function toImportInput(archive: ExportArchive): ImportArchiveInput {
  const files = new Map<string, string>();
  for (const [path, content] of archive.files) {
    if (path === "manifest.json" || path.startsWith("data/")) files.set(path, content);
  }
  const ydocs = new Map<string, Uint8Array>();
  const blobNames = new Set<string>();
  const privateBlobNames = new Set<string>();
  for (const binary of archive.binaries) {
    if (binary.kind === "bytes") ydocs.set(binary.path, binary.bytes);
    else if (binary.kind === "attachment") blobNames.add(binary.sha256);
    else privateBlobNames.add(binary.id);
  }
  return { files, ydocs, blobNames, privateBlobNames, hash: sha256 };
}

function emptyExportInput(): ExportArchiveInput {
  return {
    profile: { id: "profile1", name: "Luka", kind: "personal", picture: null },
    appVersion: "0.1.0",
    createdAt: "2026-07-11T10:00:00.000Z",
    settings: {
      flags: { tasks: true, notes: false },
      notifications: {
        quietFrom: null,
        quietTo: null,
        morningHour: "08:00",
        enabledSources: ["document", "exam"],
        snoozeDefault: "10m",
      },
    },
    data: {
      tasks: [],
      taskLists: [],
      taskSections: [],
      taskTags: [],
      taskTagLinks: [],
      taskAttachments: [],
      taskTemplates: [],
      taskDependencies: [],
      events: [],
      eventTemplates: [],
      documents: [],
      renewals: [],
      people: [],
      calendarSettings: [],
      subjects: [],
      subjectAttachments: [],
      subjectNoteLinks: [],
      exams: [],
      decks: [],
      cards: [],
      reviewLog: [],
      examTopics: [],
      plans: [],
      blocks: [],
      focusSessions: [],
      studySettings: [],
      notifications: [],
      notes: [],
      noteFolders: [],
      noteTags: [],
      noteCategories: [],
      noteTagLinks: [],
      noteTemplates: [],
      noteAttachments: [],
      noteVersions: [],
      dashboardSettings: [],
      dashboardSets: [],
      dashboardWidgets: [],
      finAccounts: [],
      finCategories: [],
      finRecurring: [],
      finTransactions: [],
      finBudgets: [],
      habits: [],
      habitEntries: [],
      fitFoods: [],
      fitMealItems: [],
      fitTargets: [],
      fitExercises: [],
      fitRoutines: [],
      fitRoutineItems: [],
      fitWorkouts: [],
      fitWorkoutSets: [],
      fitMeasurements: [],
      fitBodyProfile: [],
      canvasBoards: [],
      circuits: [],
      circuitChassis: [],
      circuitParts: [],
      circuitWires: [],
      modules: [],
    },
    hash: sha256,
  };
}

/** Every collection non-empty, every cross-reference resolved, two attachments sharing one hash, a two-deep folder nest, notes with and without a snapshot. The round trip's fixture. */
function richProfileData(): ProfileData {
  // Two rows sharing a scope get consecutive ranks rather than hand-picked
  // strings, on migration 062's own terms — these mirror the ascending
  // integer positions (1024, 2048, [3072]) this fixture carried before.
  const listRanks = rankSequence(2);
  const listRank1 = listRanks[0]!;
  const listRank2 = listRanks[1]!;
  const widgetRanks = rankSequence(3);
  const widgetRank1 = widgetRanks[0]!;
  const widgetRank2 = widgetRanks[1]!;
  const widgetRank3 = widgetRanks[2]!;
  return {
    tasks: [
      // Recurring (ADR-024), and reminded (ADR-028): the rule, the ladder and
      // the due date both of them anchor on travel together. Filed in a
      // SECTION of a non-Inbox list (TASK-004), so the round trip carries the
      // full placement rather than the default one.
      {
        id: "task-parent", profileId: "profile1", parentId: null, title: "Roditeljski zadatak",
        description: null, status: "todo", priority: "none", done: false, dueDate: "2026-08-01",
        startDate: null, createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
        completedAt: null,
        recurrence: { freq: { kind: "monthly-date", interval: 1, day: 1 }, end: { kind: "count", total: 12 } },
        reminderOffsets: [0, 3],
        listId: "list-work", sectionId: "section-doing", rank: FIRST_RANK,
      },
      {
        id: "task-child", profileId: "profile1", parentId: "task-parent", title: "Podzadatak",
        description: "Opis", status: "done", priority: "high", done: true, dueDate: null,
        startDate: "2026-07-05", createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-02T00:00:00.000Z",
        completedAt: "2026-07-02T00:00:00.000Z", recurrence: null, reminderOffsets: [],
        // A rank with a negative integer part — the rank space's mirror of
        // what used to be a position walked below zero by prepending — so the
        // round trip has to carry one verbatim.
        listId: "list-inbox", sectionId: null, rank: "hz",
      },
    ],
    // A nested list under the Inbox, so the parent chain travels too.
    taskLists: [
      {
        id: "list-inbox", profileId: "profile1", parentId: null, name: "Inbox", isInbox: true,
        defaultView: "list", viewConfig: null, rank: listRank1, createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z",
      },
      // And carrying what it remembers about its views (ADR-050): every one of
      // the four, so the round trip proves the whole shape survives rather than
      // its simplest corner.
      {
        id: "list-work", profileId: "profile1", parentId: "list-inbox", name: "Posao", isInbox: false,
        defaultView: "kanban",
        viewConfig: {
          list: { sort: { field: "dueDate", direction: "asc" }, filters: { status: "todo" } },
          kanban: { groupBy: "section" },
          cards: { sort: { field: "title", direction: "desc" } },
          calendar: { filters: { priority: "high" } },
        },
        rank: listRank2, createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    taskSections: [
      {
        id: "section-doing", listId: "list-work", name: "U toku", rank: FIRST_RANK,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    // Two tags, one of them attached: an unattached tag is as real a row as an
    // attached one, and the round trip has to carry both.
    taskTags: [
      { id: "ttag-work", profileId: "profile1", name: "posao", createdAt: "2026-07-01T00:00:00.000Z" },
      { id: "ttag-idle", profileId: "profile1", name: "kasnije", createdAt: "2026-07-01T00:00:00.000Z" },
    ],
    taskTagLinks: [{ taskId: "task-parent", tagId: "ttag-work" }],
    // Two attachments on two different tasks, the second one sharing its hash
    // with a NOTE attachment below: `blobs/` is one namespace over one on-disk
    // store, so the round trip has to carry a cross-module dedup as well as a
    // plain row.
    taskAttachments: [
      {
        id: "tatt-1", taskId: "task-parent", fileName: "ugovor.pdf", mime: "application/pdf",
        sizeBytes: 30, sha256: "c".repeat(64), createdAt: "2026-07-01T00:00:00.000Z",
      },
      {
        id: "tatt-2", taskId: "task-child", fileName: "slika.png", mime: "image/png",
        sizeBytes: 10, sha256: "a".repeat(64), createdAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    // Two templates, and the pair is the point: one carrying every field a
    // payload has (relative due date, ladder, rule, tag names, subtasks) and one
    // carrying only a title, which is the other legal extreme.
    taskTemplates: [
      {
        id: "ttpl-review", profileId: "profile1", name: "Nedeljni pregled",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-02T00:00:00.000Z",
        payload: {
          title: "Nedeljni pregled",
          description: "Prođi kroz sve liste",
          priority: "high",
          dueOffsetDays: 7,
          reminderOffsets: [0, 1],
          recurrence: { freq: { kind: "weekly", interval: 1, days: [1] }, end: { kind: "never" } },
          tagNames: ["posao", "kasnije"],
          subtaskTitles: ["Inbox na nulu", "Pregledaj kalendar"],
        },
      },
      {
        id: "ttpl-bare", profileId: "profile1", name: "Brza beleška",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
        payload: {
          title: "Zapiši", description: null, priority: "none", dueOffsetDays: null,
          reminderOffsets: [], recurrence: null, tagNames: [], subtaskTitles: [],
        },
      },
    ],
    // A real edge between the two tasks (ADR-037): the DIRECTION is the record,
    // so a round trip that lost it would restore a plan with its order reversed
    // and nothing on screen to say so.
    taskDependencies: [{ blockerId: "task-child", blockedId: "task-parent" }],
    events: [
      {
        id: "event-1", profileId: "profile1", title: "Sastanak", description: null,
        startAt: "2026-07-11T10:00:00.000Z", endAt: "2026-07-11T11:00:00.000Z", allDay: false,
        location: "Kancelarija", category: "posao", createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z",
        recurrence: { freq: { kind: "weekly", interval: 1, days: [5] }, end: { kind: "until", date: "2026-12-31" } },
        recurrenceExdates: ["2026-07-18", "2026-08-15"],
        reminderOffsets: [10, 1440],
      },
    ],
    // Two templates, and the pair is the point: one carrying every field a
    // payload has — a time of day, a duration, the three text fields, a ladder
    // and a rule — and one all-day carrying only a title, which is the other
    // legal extreme (an all-day template may hold neither clock nor duration).
    eventTemplates: [
      {
        id: "etpl-training", profileId: "profile1", name: "Trening",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-02T00:00:00.000Z",
        payload: {
          title: "Trening",
          allDay: false,
          startTime: "18:30",
          durationMinutes: 90,
          location: "Teretana",
          description: "Noge i leđa",
          category: "zdravlje",
          reminderOffsets: [10, 60],
          recurrence: { freq: { kind: "weekly", interval: 1, days: [1, 3] }, end: { kind: "never" } },
        },
      },
      {
        id: "etpl-holiday", profileId: "profile1", name: "Slobodan dan",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
        payload: {
          title: "Slobodan dan", allDay: true, startTime: null, durationMinutes: null,
          location: null, description: null, category: null,
          reminderOffsets: [], recurrence: null,
        },
      },
    ],
    documents: [
      {
        id: "doc-1", profileId: "profile1", docType: "licna_karta", label: "Lična karta",
        expiryDate: "2030-01-01", reminderOffsets: [90, 30, 7], notes: null,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    renewals: [
      { id: "renewal-1", documentId: "doc-1", previousExpiry: "2020-01-01", renewedAt: "2026-01-01T00:00:00.000Z" },
    ],
    people: [
      {
        id: "person-1", profileId: "profile1", name: "Marko", kind: "birthday", month: 3, day: 14,
        year: 1990, note: "Voli čaj", createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z",
      },
      // A leap-day birthday with no known year and no note — the two shapes a
      // person row can legitimately take beside the fully-filled one above.
      {
        id: "person-2", profileId: "profile1", name: "Prestupna", kind: "anniversary", month: 2, day: 29,
        year: null, note: null, createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    // Deliberately SET (ADR-054): a round trip that carried the both-null
    // default would pass even if the record were dropped entirely.
    calendarSettings: [
      { profileId: "profile1", semesterStart: "2026-10-01", semesterEnd: "2027-01-31" },
    ],
    subjects: [
      {
        id: "subj-1", profileId: "profile1", name: "Analiza", color: "jade", semester: null,
        archived: false, targetRetention: null,
        createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    // One material and one linked note (STUDY-001): the material's bytes join
    // the same `blobs/` namespace the two attachment tables above already share,
    // and the link's other end lives in `data/notes.ndjson` — a reference the
    // reader has to resolve ACROSS files.
    subjectAttachments: [
      {
        id: "satt-1", subjectId: "subj-1", fileName: "skripta.pdf", mime: "application/pdf",
        sizeBytes: 40, sha256: "d".repeat(64), createdAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    subjectNoteLinks: [
      { subjectId: "subj-1", noteId: "note-1", createdAt: "2026-07-02T00:00:00.000Z" },
    ],
    exams: [
      {
        id: "exam-1", profileId: "profile1", subjectId: "subj-1", examType: "pismeni",
        examDate: "2026-08-01", scope: null, createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    decks: [
      {
        id: "deck-1", profileId: "profile1", subjectId: "subj-1", name: "Glava 1", targetRetention: 0.95,
        createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    cards: [
      {
        id: "card-1", profileId: "profile1", deckId: "deck-1", front: "Q1", back: "A1",
        sourceNoteId: null, sourceBlockKey: null,
        kind: "basic", clozeText: null, clozeOrdinal: null, problemSteps: null,
        due: "2026-01-02T00:00:00.000Z", stability: 1, difficulty: 2, elapsedDays: 0,
        scheduledDays: 1, learningSteps: 0, reps: 0, lapses: 0, state: 0, lastReview: null,
        createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      },
      // Note-sourced (NOTE-006): the pair the archive shipped without, and the
      // reason the round trip below is the acceptance criterion rather than a
      // formality — this card's FSRS history only survives while its origin does.
      {
        id: "card-2", profileId: "profile1", deckId: "deck-1", front: "Q2", back: "A2",
        sourceNoteId: "note-1", sourceBlockKey: "blok-1",
        kind: "basic", clozeText: null, clozeOrdinal: null, problemSteps: null,
        due: "2026-01-05T00:00:00.000Z", stability: 4, difficulty: 6, elapsedDays: 2,
        scheduledDays: 3, learningSteps: 1, reps: 5, lapses: 1, state: 2,
        lastReview: "2026-01-02T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z",
      },
      // Cloze (STUDY-006 / ADR-042): the rendered sides AND the template they
      // were derived from. A restore that dropped `clozeText` would leave a
      // card whose owner can no longer edit anything about it.
      {
        id: "card-3", profileId: "profile1", deckId: "deck-1",
        front: "Glavni grad je […], a reka je Sava.",
        back: "Glavni grad je Beograd, a reka je Sava.",
        sourceNoteId: null, sourceBlockKey: null,
        kind: "cloze", clozeText: "Glavni grad je {{Beograd}}, a reka je {{Sava}}.",
        clozeOrdinal: 1, problemSteps: null,
        due: "2026-01-06T00:00:00.000Z", stability: 2, difficulty: 3, elapsedDays: 1,
        scheduledDays: 2, learningSteps: 0, reps: 2, lapses: 0, state: 2,
        lastReview: "2026-01-04T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-04T00:00:00.000Z",
      },
      // Problem (ADR-046): a BASIC card that also carries the worked solution
      // its `back` was derived from. A restore that dropped `problemSteps`
      // would keep the answer but lose the steps the reviewer reveals one at a
      // time — and the only text its owner can edit.
      {
        id: "card-4", profileId: "profile1", deckId: "deck-1",
        front: "Nađi izvod od $x^2$ u tački $x=1$.",
        back: "Izvod je $2x$.\n\nU tački $x=1$ to je $2$.",
        sourceNoteId: null, sourceBlockKey: null,
        kind: "basic", clozeText: null, clozeOrdinal: null,
        problemSteps: "Izvod je $2x$.\n--\nU tački $x=1$ to je $2$.",
        due: "2026-01-07T00:00:00.000Z", stability: 3, difficulty: 4, elapsedDays: 0,
        scheduledDays: 1, learningSteps: 0, reps: 1, lapses: 0, state: 2,
        lastReview: "2026-01-05T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-05T00:00:00.000Z",
      },
    ],
    reviewLog: [
      {
        id: "review-1", profileId: "profile1", cardId: "card-1", rating: 3, state: 2,
        due: "2026-01-03T00:00:00.000Z", stability: 1, difficulty: 2, elapsedDays: 1,
        lastElapsedDays: 0, scheduledDays: 1, learningSteps: 0, review: "2026-01-02T00:00:00.000Z",
        createdAt: "2026-01-02T00:00:00.000Z",
      },
    ],
    // Two topics (ADR-063): one deck-linked with a confidence, one CUT and
    // unknown — a round trip where every topic looked the same would pass even
    // if a field were dropped on the way out.
    examTopics: [
      {
        id: "topic-1", profileId: "profile1", examId: "exam-1", name: "Grafovi", sortOrder: 0,
        confidence: 40, deckId: "deck-1", cut: false, createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "topic-2", profileId: "profile1", examId: "exam-1", name: "Stabla", sortOrder: 1,
        confidence: null, deckId: null, cut: true, createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    plans: [
      {
        id: "plan-1", profileId: "profile1", examId: "exam-1", dailyMinutes: 60,
        startDate: "2026-07-01", examWeekBoost: true,
        // Deliberately NON-null (ADR-063): a round trip on the default would
        // pass even if the vector were dropped on the way out.
        weekdayMinutes: [60, 60, 0, 60, 0, 0, 90],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    blocks: [
      {
        id: "block-1", planId: "plan-1", profileId: "profile1", blockDate: "2026-07-02",
        minutes: 60, status: "planned",
        // NON-default on all three (ADR-063), for the vector's reason above.
        topicId: "topic-1", kind: "revision", pinned: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    focusSessions: [
      {
        id: "focus-1", profileId: "profile1", subjectId: "subj-1", startedAt: "2026-07-01T10:00:00.000Z",
        endedAt: "2026-07-01T11:00:00.000Z", kind: "work", plannedMinutes: null, pausedSeconds: 0,
        outcome: null, cycleIndex: 0, taskId: null, label: null,
        createdAt: "2026-07-01T11:00:00.000Z", updatedAt: "2026-07-01T11:00:00.000Z",
      },
      // A Pomodoro phase: no subject, a plan, a pause, a task the archive does
      // not carry — the whole 1.34.0 shape in one row.
      {
        id: "focus-2", profileId: "profile1", subjectId: null, startedAt: "2026-07-01T12:00:00.000Z",
        endedAt: "2026-07-01T12:30:00.000Z", kind: "short_break", plannedMinutes: 5,
        pausedSeconds: 60, outcome: "stopped", cycleIndex: 2, taskId: "task-gone",
        label: "Pisanje izveštaja",
        createdAt: "2026-07-01T12:30:00.000Z", updatedAt: "2026-07-01T12:30:00.000Z",
      },
    ],
    // Deliberately NON-default on all three (STUDY-007): a round trip that
    // carried the defaults would pass even if the record were dropped entirely.
    studySettings: [
      { profileId: "profile1", targetRetention: 0.95, newPerDay: 7, maxReviewsPerDay: 120 },
    ],
    notifications: [
      {
        id: "notif-1", profileId: "profile1", source: "exam", entityId: "exam-1", occurrenceKey: "d-1",
        title: "Ispit sutra", body: "Analiza — pismeni", status: "delivered", snoozedUntil: null,
        deliveredAt: "2026-07-10T08:00:00.000Z", createdAt: "2026-07-10T08:00:00.000Z",
        updatedAt: "2026-07-10T08:00:00.000Z",
      },
    ],
    // One folder of each shape (NOTE-002): a round trip where every folder
    // opened as a list would pass even if `defaultView` were dropped on the way
    // out, since "absent" and "list" parse back to the same thing.
    noteFolders: [
      {
        id: "folder-root", profileId: "profile1", parentId: null, name: "Posao", color: "zlato",
        defaultTemplateId: "builtin:sastanak", isCaptureDefault: true, defaultView: "list",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
      {
        id: "folder-child", profileId: "profile1", parentId: "folder-root", name: "Projekti", color: null,
        defaultTemplateId: null, isCaptureDefault: false, defaultView: "cards",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    noteTags: [{ id: "tag-1", profileId: "profile1", name: "posao", createdAt: "2026-07-01T00:00:00.000Z" }],
    // One category with a swatch and one without (NOTE-002), and only ONE of
    // the two notes carries one — so a round trip that dropped `categoryId`
    // could not pass by accident.
    noteCategories: [
      {
        id: "cat-1", profileId: "profile1", name: "sastanak", color: "bronza",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
      {
        id: "cat-2", profileId: "profile1", name: "dnevnik", color: null,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    notes: [
      {
        id: "note-1", profileId: "profile1", title: "Prva beleška", folderId: "folder-child",
        categoryId: "cat-1",
        pinned: true, cardDeckId: "deck-1", createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z", snapshot: docSnapshot("Sadržaj prve beleške"),
      },
      {
        id: "note-2", profileId: "profile1", title: "Druga beleška", folderId: null,
        categoryId: null,
        pinned: false, cardDeckId: null, createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z", snapshot: null,
      },
    ],
    noteTagLinks: [{ noteId: "note-1", tagId: "tag-1" }],
    noteTemplates: [
      {
        id: "tmpl-1", profileId: "profile1", name: "Sastanak", content: '{"type":"doc","content":[]}',
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    noteAttachments: [
      {
        id: "att-1", noteId: "note-1", fileName: "slika.png", mime: "image/png", sizeBytes: 10,
        sha256: "a".repeat(64), createdAt: "2026-07-01T00:00:00.000Z",
      },
      {
        id: "att-2", noteId: "note-1", fileName: "slika2.png", mime: "image/png", sizeBytes: 20,
        sha256: "a".repeat(64), createdAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    noteVersions: [
      {
        noteId: "note-1", coveredSeq: 1, title: "Prva beleška v1", createdAt: "2026-07-01T00:00:00.000Z",
        snapshot: docSnapshot("Verzija 1"),
      },
      {
        noteId: "note-1", coveredSeq: 2, title: "Prva beleška v2", createdAt: "2026-07-01T01:00:00.000Z",
        snapshot: docSnapshot("Verzija 2"),
      },
    ],
    // A background sharing the attachments' hash deliberately (ADR-041): the
    // blob union has to declare it ONCE, and the round trip has to carry the
    // settings row whole either way. The active board (ADR-055) names the
    // named set below, so the pointer's round trip is proved too.
    dashboardSettings: [
      {
        profileId: "profile1", backgroundHash: "a".repeat(64), backgroundMime: "image/jpeg",
        backgroundSizeBytes: 10, backgroundDim: 65, activeSetId: "dset-1",
      },
    ],
    // One named board (DASH-008 / ADR-055), so the round trip carries a set
    // row, a widget filed into it AND widgets on the default (null) board.
    dashboardSets: [
      {
        id: "dset-1", profileId: "profile1", name: "Fakultet", rank: FIRST_RANK,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    // A rearranged layout (ADR-045): the same widget placed twice at different
    // sizes — a layout, not a mistake — plus one carrying config, so the round
    // trip proves the opaque JSON survives verbatim. `setId` explicit on every
    // row, null and named alike: the writer emits the resolved value.
    dashboardWidgets: [
      {
        instanceId: "dw-1", profileId: "profile1", widgetId: "calendar:danas", size: "L",
        rank: widgetRank1, config: null,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-02T00:00:00.000Z",
        setId: null,
      },
      {
        instanceId: "dw-2", profileId: "profile1", widgetId: "study:ispiti", size: "S",
        rank: widgetRank2, config: '{"limit":3}',
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
        setId: null,
      },
      {
        instanceId: "dw-3", profileId: "profile1", widgetId: "calendar:danas", size: "S",
        rank: widgetRank3, config: null,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
        setId: "dset-1",
      },
    ],
    // FIN (migration 051): two accounts in one currency plus a third in
    // another, so the round trip carries both an ordinary flow and a TRANSFER —
    // one row, both sides, no category — and proves nothing sums across
    // currencies on the way through.
    finAccounts: [
      {
        id: "fin-acc-1", profileId: "profile1", name: "Tekući", kind: "current",
        currency: "RSD", openingBalance: 1000_00, archived: false,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
      {
        id: "fin-acc-2", profileId: "profile1", name: "Štednja", kind: "savings",
        currency: "RSD", openingBalance: 0, archived: false,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
      // Archived and in another currency — both facts have to survive.
      {
        id: "fin-acc-3", profileId: "profile1", name: "Stari devizni", kind: "card",
        currency: "EUR", openingBalance: -250_00, archived: true,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-02T00:00:00.000Z",
      },
    ],
    finCategories: [
      {
        id: "fin-cat-1", profileId: "profile1", name: "Hrana", kind: "expense",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
      // The same NAME under the other kind: two rows, and the round trip must
      // keep them two.
      {
        id: "fin-cat-2", profileId: "profile1", name: "Pokloni", kind: "expense",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
      {
        id: "fin-cat-3", profileId: "profile1", name: "Pokloni", kind: "income",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    // FIN slice d: a subscription with an ADR-024 rule, a cursor already past
    // its first charge, and a reminder lead. PAUSED (ADR-074) rather than
    // running, on this fixture's usual discipline: a round trip over the default
    // would pass even if the field were dropped on the way out — and the field
    // dropped here is the one whose loss makes a restore charge somebody again.
    finRecurring: [
      {
        id: "fin-rec-1", profileId: "profile1", accountId: "fin-acc-1", categoryId: "fin-cat-1",
        name: "Netflix", amount: -11_90, payee: null, note: null,
        recurrence: {
          freq: { kind: "monthly-date", interval: 1, day: 5 },
          end: { kind: "never" },
        },
        startDate: "2026-07-05", nextRun: "2026-08-05", reminderDays: 2,
        pausedAt: "2026-07-20T09:00:00.000Z",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-05T09:00:00.000Z",
      },
    ],
    finTransactions: [
      {
        id: "fin-tx-1", profileId: "profile1", accountId: "fin-acc-1", counterAccountId: null,
        categoryId: "fin-cat-1", date: "2026-07-02", amount: -1250, payee: "Maxi",
        note: "nedeljna kupovina", recurringId: null,
        // A row a bank-statement CSV brought in (`1.29.0`, migration 052). Its
        // fingerprint must survive the round trip verbatim: an archive that
        // dropped it would let a restored profile re-import the very same
        // statement as a second copy of itself.
        importKey: '["2026-07-02",-1250,"Maxi","nedeljna kupovina",1]',
        createdAt: "2026-07-02T09:00:00.000Z", updatedAt: "2026-07-02T09:00:00.000Z",
      },
      // The charge that subscription generated: an ordinary row that merely
      // remembers what made it.
      {
        id: "fin-tx-5", profileId: "profile1", accountId: "fin-acc-1", counterAccountId: null,
        categoryId: "fin-cat-1", date: "2026-07-05", amount: -11_90, payee: "Netflix", note: null,
        importKey: null,
        recurringId: "fin-rec-1",
        createdAt: "2026-07-05T09:00:00.000Z", updatedAt: "2026-07-05T09:00:00.000Z",
      },
      // Uncategorized income, and a refund back onto an expense category: both
      // legitimate, both preserved sign for sign.
      {
        id: "fin-tx-2", profileId: "profile1", accountId: "fin-acc-1", counterAccountId: null,
        categoryId: null, date: "2026-07-03", amount: 50_00, payee: null, note: null,
        importKey: null, recurringId: null,
        createdAt: "2026-07-03T09:00:00.000Z", updatedAt: "2026-07-03T09:00:00.000Z",
      },
      {
        id: "fin-tx-3", profileId: "profile1", accountId: "fin-acc-1", counterAccountId: null,
        categoryId: "fin-cat-1", date: "2026-07-04", amount: 300, payee: "Maxi", note: null,
        importKey: null, recurringId: null,
        createdAt: "2026-07-04T09:00:00.000Z", updatedAt: "2026-07-04T09:00:00.000Z",
      },
      // The transfer: ONE row, both sides named, no category, same currency.
      {
        id: "fin-tx-4", profileId: "profile1", accountId: "fin-acc-1",
        counterAccountId: "fin-acc-2", categoryId: null, date: "2026-07-05", amount: -300_00,
        payee: null, note: null, importKey: null, recurringId: null,
        createdAt: "2026-07-05T09:00:00.000Z", updatedAt: "2026-07-05T09:00:00.000Z",
      },
    ],
    finBudgets: [
      {
        id: "fin-bud-1", profileId: "profile1", categoryId: "fin-cat-1", currency: "RSD",
        amount: 300_00,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
      // The same category, a second currency: a second allowance, because there
      // is no rate that could fold them into one.
      {
        id: "fin-bud-2", profileId: "profile1", categoryId: "fin-cat-1", currency: "EUR",
        amount: 200_00,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    habits: [
      // Both schedule kinds, because neither expresses the other and the round
      // trip has to prove both survive it.
      {
        id: "habit-1", profileId: "profile1", name: "Teretana", color: "maslina",
        schedule: { kind: "days", weekdays: [1, 3, 5] }, target: null, unit: null,
        reminderTime: "07:30", archivedAt: null,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
      {
        id: "habit-2", profileId: "profile1", name: "Voda", color: null,
        schedule: { kind: "quota", perWeek: 5 }, target: 8, unit: "čaša",
        reminderTime: null, archivedAt: null,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
      // ARCHIVED, and still here: the fact travels beside the row rather than
      // instead of it (migration 055's two independent timestamps).
      {
        id: "habit-3", profileId: "profile1", name: "Čitanje", color: "zlato",
        schedule: { kind: "days", weekdays: [1, 2, 3, 4, 5, 6, 7] }, target: 20, unit: "strana",
        reminderTime: "21:00", archivedAt: "2026-07-06T00:00:00.000Z",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-06T00:00:00.000Z",
      },
    ],
    habitEntries: [
      {
        id: "habit-entry-1", habitId: "habit-1", date: "2026-07-01", value: 1,
        createdAt: "2026-07-01T18:00:00.000Z", updatedAt: "2026-07-01T18:00:00.000Z",
      },
      {
        id: "habit-entry-2", habitId: "habit-1", date: "2026-07-03", value: 1,
        createdAt: "2026-07-03T18:00:00.000Z", updatedAt: "2026-07-03T18:00:00.000Z",
      },
      // A counted day, on the habit that has a target — the same table, one
      // nullable column apart.
      {
        id: "habit-entry-3", habitId: "habit-2", date: "2026-07-01", value: 8,
        createdAt: "2026-07-01T21:00:00.000Z", updatedAt: "2026-07-01T21:00:00.000Z",
      },
      {
        id: "habit-entry-4", habitId: "habit-3", date: "2026-07-02", value: 25,
        createdAt: "2026-07-02T22:00:00.000Z", updatedAt: "2026-07-02T22:00:00.000Z",
      },
    ],
    // FIT (migration 058). The user's OWN food only — the app's catalogue is not
    // in an archive at all, which is why the two meal items below point at both
    // kinds of reference and neither is resolved by anything.
    fitFoods: [
      {
        id: "fit-food-1", profileId: "profile1", name: "Mamin ajvar", category: "povrce",
        per100g: { kcal: 120, protein: 1.5, carbs: 9, fat: 8.5, fiber: 2.5, sugar: 5, sodiumMg: 480 },
        servings: [{ label: "1 kašika", grams: 15 }],
        notes: "Domaći, bez šećera.",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    fitMealItems: [
      // A catalogue reference: names app-shipped data that is not a row anywhere,
      // and rides with its own snapshot so the day reads without it.
      {
        id: "fit-item-1", profileId: "profile1", date: "2026-07-01", slot: "rucak",
        foodRef: "catalogue:pilece-belo-meso-peceno", label: "Pileće belo meso, pečeno",
        grams: 187.5,
        per100g: { kcal: 165, protein: 31, carbs: 0, fat: 3.57, fiber: 0, sugar: 0, sodiumMg: 74 },
        createdAt: "2026-07-01T13:00:00.000Z", updatedAt: "2026-07-01T13:00:00.000Z",
      },
      // A user reference, to the food above.
      {
        id: "fit-item-2", profileId: "profile1", date: "2026-07-01", slot: "vecera",
        foodRef: "user:fit-food-1", label: "Mamin ajvar", grams: 30,
        per100g: { kcal: 120, protein: 1.5, carbs: 9, fat: 8.5, fiber: 2.5, sugar: 5, sodiumMg: 480 },
        createdAt: "2026-07-01T20:00:00.000Z", updatedAt: "2026-07-01T20:00:00.000Z",
      },
    ],
    // A calorie goal and nothing else — three nulls beside it, which is the
    // ordinary case rather than an edge one.
    fitTargets: [
      {
        profileId: "profile1", kcal: 2200, proteinG: null, carbsG: null, fatG: null,
        updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    // FIT training & body (migration 060). One user exercise, referenced by a
    // routine item AND a logged set — the same round trip `fitFoods` proves
    // one table over, plus a catalogue reference beside it so both halves of
    // `exerciseRef`'s grammar travel.
    fitExercises: [
      {
        id: "fit-exercise-1", profileId: "profile1", name: "Moja varijanta zgiba",
        nameEn: "My pull-up variation", primaryMuscles: ["latovi", "biceps"],
        secondaryMuscles: ["podlaktica"], equipment: "sopstvena-tezina",
        pattern: "vertikalno-privlacenje", unilateral: false, metric: "reps", notes: "Uža hvat.",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    fitRoutines: [
      {
        id: "fit-routine-1", profileId: "profile1", name: "Povuci dan", notes: "Leđa i biceps.",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    // Two lines: one with every target set, one with none — "as many sets as
    // it takes" is a real prescription, and the round trip has to carry both.
    fitRoutineItems: [
      {
        id: "fit-routine-item-1", profileId: "profile1", routineId: "fit-routine-1", position: 0,
        exerciseRef: "catalogue:zgibovi", label: "Zgibovi", targetSets: 4,
        targetRepsMin: 6, targetRepsMax: 10, targetSeconds: null, targetWeightKg: null, targetDistanceM: null, restSeconds: null,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
      {
        id: "fit-routine-item-2", profileId: "profile1", routineId: "fit-routine-1", position: 1,
        exerciseRef: "user:fit-exercise-1", label: "Moja varijanta zgiba",
        targetSets: null, targetRepsMin: null, targetRepsMax: null, targetSeconds: null, targetWeightKg: null, targetDistanceM: null, restSeconds: null,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    // A FINISHED session, started from the routine above — `routineRef` names a
    // row this archive carries, but the rule never resolves it (it has no
    // reference rule at all), so an unresolvable one would round-trip exactly
    // the same.
    fitWorkouts: [
      {
        id: "fit-workout-1", profileId: "profile1", day: "2026-07-06",
        startedAt: "2026-07-06T17:00:00.000Z", endedAt: "2026-07-06T18:00:00.000Z",
        routineRef: "fit-routine-1", routineLabel: "Povuci dan", notes: "",
        createdAt: "2026-07-06T17:00:00.000Z", updatedAt: "2026-07-06T18:00:00.000Z",
      },
    ],
    // Two sets, the pair proving the snapshot travels independent of the
    // exercise it names: a bodyweight set (reps only) and a loaded one.
    fitWorkoutSets: [
      {
        id: "fit-set-1", profileId: "profile1", workoutId: "fit-workout-1", position: 0,
        exerciseRef: "catalogue:zgibovi", label: "Zgibovi", metric: "reps",
        primaryMuscles: ["latovi", "biceps"], kind: "working",
        weightKg: null, reps: 10, seconds: null, distanceM: null, rir: 2,
        createdAt: "2026-07-06T17:05:00.000Z", updatedAt: "2026-07-06T17:05:00.000Z",
      },
      {
        id: "fit-set-2", profileId: "profile1", workoutId: "fit-workout-1", position: 1,
        exerciseRef: "user:fit-exercise-1", label: "Moja varijanta zgiba", metric: "weighted_reps",
        primaryMuscles: ["latovi", "biceps", "podlaktica"], kind: "drop",
        weightKg: 10, reps: 6, seconds: null, distanceM: null, rir: null,
        createdAt: "2026-07-06T17:10:00.000Z", updatedAt: "2026-07-06T17:10:00.000Z",
      },
    ],
    // A FULL reading — every optional field present, muscle as a percentage,
    // all six tape sites — so the round trip proves the whole nested shape
    // survives rather than its emptiest corner.
    fitMeasurements: [
      {
        profileId: "profile1", day: "2026-07-06", weightKg: 82.4, bodyFatPercent: 18.5,
        muscle: { unit: "percent", value: 44.2 }, waterPercent: 55,
        circumferences: { neck: 40, chest: 105, upperArm: 36, waist: 88, hip: 100, thigh: 58 },
        createdAt: "2026-07-06T07:00:00.000Z", updatedAt: "2026-07-06T07:00:00.000Z",
      },
    ],
    fitBodyProfile: [
      {
        profileId: "profile1", sex: "male", birthDate: "1996-03-14", heightCm: 181,
        activity: "moderate",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ],
    // A board with something drawn on it AND an embedded image — the image is
    // the part of a scene with no natural bound, and it rides INSIDE the row
    // rather than in `blobs/`, so the round trip is what proves the whole
    // document survives with nothing lifted out of it.
    canvasBoards: [
      {
        id: "board-schema", profileId: "profile1", name: "Šema baze",
        scene: {
          type: "excalidraw",
          version: 2,
          source: "nexus",
          elements: [
            { id: "el-rect", type: "rectangle", x: 10, y: 20, width: 100, height: 60 },
            { id: "el-img", type: "image", fileId: "file-1", x: 0, y: 0 },
          ],
          appState: { gridSize: 20, objectsSnapModeEnabled: true },
          files: { "file-1": { mimeType: "image/png", dataURL: "data:image/png;base64,AAAA" } },
        },
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-02T00:00:00.000Z",
      },
    ],
    // One circuit, one machine, three parts, one wire — four tables that
    // reference each other, so the round trip proves the writer's parent-first
    // order and the reader's reference rules together. Two optional fields ride
    // here and both are exercised present AND absent: the resistor carries a
    // `value` the board does not, and the ranger carries a `mount` neither of
    // the others does. An archive that wrote `value: null` or `mount: null` for
    // the board would come back with a field the fixture does not have.
    circuits: [
      {
        id: "circuit-blink", profileId: "profile1", name: "Trepćuća dioda", notes: "5 V, GND na levu šinu",
        createdAt: "2026-07-03T00:00:00.000Z", updatedAt: "2026-07-04T00:00:00.000Z",
      },
    ],
    circuitChassis: [
      {
        circuitId: "circuit-blink", shape: "diff-rover",
        bodyLength: 20, bodyWidth: 14, bodyHeight: 6,
        wheelRadius: 3.2, wheelWidth: 2.5, wheelTrack: 16, wheelBase: 12,
        bodyMass: 900, wheelMass: 40,
        createdAt: "2026-07-03T00:00:00.000Z", updatedAt: "2026-07-04T00:00:00.000Z",
      },
    ],
    circuitParts: [
      {
        id: "part-uno", circuitId: "circuit-blink", componentId: "arduino-uno", label: "",
        x: 0, y: 0, rotation: 0,
        createdAt: "2026-07-03T00:00:00.000Z", updatedAt: "2026-07-03T00:00:00.000Z",
      },
      {
        id: "part-r1", circuitId: "circuit-blink", componentId: "resistor", label: "R1",
        x: 180.5, y: -40, rotation: 90, value: 220,
        createdAt: "2026-07-03T00:00:00.000Z", updatedAt: "2026-07-04T00:00:00.000Z",
      },
      {
        id: "part-tof", circuitId: "circuit-blink", componentId: "vl53l0x", label: "Daljinar",
        x: -60, y: 120, rotation: 180, mount: "front",
        createdAt: "2026-07-03T00:00:00.000Z", updatedAt: "2026-07-03T00:00:00.000Z",
      },
    ],
    circuitWires: [
      {
        id: "wire-d9", circuitId: "circuit-blink",
        fromPartId: "part-uno", fromPinId: "D9", toPartId: "part-r1", toPinId: "1",
        colour: "yellow",
        createdAt: "2026-07-03T00:00:00.000Z", updatedAt: "2026-07-03T00:00:00.000Z",
      },
    ],
    modules: [],
  };
}

/** What a restore did with the rows whose parent the archive does not have. */
function settledOf(result: ImportArchiveResult): [string, "kept" | "left out", string | null][] {
  return result.settled.map(({ type, kept, name }) => [type, kept ? "kept" : "left out", name]);
}

describe("parseImportArchive — round trip", () => {
  it("parses buildExportArchive's own output back to the exact ProfileData it was given", () => {
    const input: ExportArchiveInput = { ...emptyExportInput(), data: richProfileData() };
    const archive = buildExportArchive(input);
    const result = parseImportArchive(toImportInput(archive));

    expect(result.problems).toEqual([]);
    expect(result.manifest).not.toBeNull();
    expect(result.data).toEqual(input.data);
  });
});

describe("parseImportArchive — files it does not know", () => {
  it("ignores the archive's own data/calendar.ics, which `toImportInput` hands it verbatim", () => {
    const archive = buildExportArchive({ ...emptyExportInput(), data: richProfileData() });
    const input = toImportInput(archive);

    // The convenience copy really is in the map this reader was handed — the
    // tolerance below is not vacuous (CAL-008: it is checksummed by nobody and
    // parsed by nobody, so a restore must simply not care that it is there).
    expect(input.files.has("data/calendar.ics")).toBe(true);
    expect(parseImportArchive(input).problems).toEqual([]);
  });

  it("ignores an entirely unknown data file too", () => {
    const files = baseFiles();
    files.set("data/whatever.txt", "ne znam šta je ovo");
    expect(parseImportArchive(emptyInputWith(files)).problems).toEqual([]);
  });
});

describe("parseImportArchive — empty archive", () => {
  it("round-trips zero rows everywhere with no problems", () => {
    const input = emptyExportInput();
    const archive = buildExportArchive(input);
    const result = parseImportArchive(toImportInput(archive));

    expect(result.problems).toEqual([]);
    expect(result.data).toEqual(input.data);
  });
});

// --- Manifest-shaped fixtures for the per-problem-code tests below ----------

interface BaseFilesOptions {
  schemaVersion?: string;
  fileContents?: Partial<Record<string, string>>;
  /**
   * What the manifest's `profile.picture` says (SET-001, `1.18.0`). ABSENT here
   * leaves the key off the manifest entirely — the pre-`1.18.0` shape, and the
   * default every other test in this file keeps reading against.
   */
  profilePicture?: unknown;
  /**
   * What the manifest's `profile.kind` says (ADR-058, `1.22.0`). ABSENT here
   * leaves the key off the manifest entirely — the pre-`1.22.0` shape, which
   * must parse as `"personal"`.
   */
  profileKind?: unknown;
}

const EMPTY_DATA_FILE_NAMES = [
  "data/tasks.ndjson",
  "data/calendar.ndjson",
  "data/study.ndjson",
  "data/notifications.ndjson",
  "data/notes.ndjson",
  "data/dashboard.ndjson",
  // ADR-057 §6 (`1.23.0`) — always written, empty when no private notes ride.
  // The 1.22-era test below strips it (and its checksum) back off, because a
  // 1.22 writer never produced it.
  "data/private-notes.ndjson",
  // FIN (migration 051, `1.28.0`) — always written, empty for a profile that
  // keeps no ledger.
  "data/finance.ndjson",
  // HABIT (migration 055, `1.32.0`) — always written, empty for a profile that
  // keeps no habits. The pre-1.32 test below strips it (and its checksum) back
  // off, because a 1.31 writer never produced it.
  "data/habits.ndjson",
  // CANV (migration 059, `1.36.0`) — always written, empty for a profile that
  // drew nothing. The pre-1.36 test below strips it (and its checksum) back
  // off, on the habits file's exact terms.
  "data/canvas.ndjson",
  // FIT's own file already existed at `1.35.0` (nutrition); added HERE only
  // because no dedicated per-field describe block needed it before FIT training
  // (`1.37.0`) arrived — every test above this line that never touches fitness
  // rows is unaffected, since the file was always empty for them either way.
  "data/fitness.ndjson",
  // ELEC (migration 067, `1.40.0`) — always written, empty for a profile that
  // wired nothing. The pre-1.40 test below strips it (and its checksum) back
  // off, on the canvas file's exact terms.
  "data/electronics.ndjson",
] as const;

/** A minimal, fully valid manifest+data-files set (5 empty NDJSON files, checksums matching), so an individual test can override exactly one thing and stay isolated from every other rule. */
function baseFiles(options: BaseFilesOptions = {}): Map<string, string> {
  const contents: Record<string, string> = { ...Object.fromEntries(EMPTY_DATA_FILE_NAMES.map((p) => [p, ""])) };
  for (const [path, content] of Object.entries(options.fileContents ?? {})) {
    if (content !== undefined) contents[path] = content;
  }

  const checksums: Record<string, string> = {};
  for (const path of EMPTY_DATA_FILE_NAMES) checksums[path] = sha256(contents[path] ?? "");

  const manifest = {
    schemaVersion: options.schemaVersion ?? INTERCHANGE_SCHEMA_VERSION,
    appVersion: "0.1.0",
    createdAt: "2026-07-11T10:00:00.000Z",
    profile: {
      id: "profile1",
      name: "Luka",
      ...("profilePicture" in options ? { picture: options.profilePicture } : {}),
      ...("profileKind" in options ? { kind: options.profileKind } : {}),
    },
    settings: {
      flags: {},
      notifications: { quietFrom: null, quietTo: null, morningHour: "08:00", enabledSources: [] },
    },
    modules: [],
    checksums,
    blobs: [],
  };

  const files = new Map<string, string>();
  files.set("manifest.json", JSON.stringify(manifest));
  for (const path of EMPTY_DATA_FILE_NAMES) files.set(path, contents[path] ?? "");
  return files;
}

function emptyInputWith(files: Map<string, string>, extra: Partial<ImportArchiveInput> = {}): ImportArchiveInput {
  return { files, ydocs: new Map(), blobNames: new Set(), hash: sha256, ...extra };
}

/** The list `VALID_TASK` lives in — a task at this build's era must always name one, so the two travel together (see `tasksFile`). */
const VALID_TASK_LIST = {
  type: "task-list", id: "tl1", profileId: "profile1", parentId: null, name: "Inbox",
  isInbox: true, defaultView: "list", rank: FIRST_RANK,
  createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
};

const VALID_TASK = {
  type: "task", id: "t1", profileId: "profile1", parentId: null, title: "A", description: null,
  status: "todo", priority: "none", done: false, dueDate: null, startDate: null,
  createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z", completedAt: null,
  recurrence: null, reminderOffsets: [], listId: "tl1", sectionId: null, rank: FIRST_RANK,
};

/**
 * `data/tasks.ndjson` holding `rows` behind the list they reference, so a test
 * that cares about a TASK does not have to restate its container. Line numbers
 * therefore start at 2 for the first task — the tests that assert one say so.
 */
function tasksFile(rows: readonly Record<string, unknown>[]): string {
  return ndjson([VALID_TASK_LIST, ...rows]);
}

const VALID_EVENT = {
  type: "event", id: "e1", profileId: "profile1", title: "Sastanak", description: null,
  startAt: "2026-07-10T09:00:00.000Z", endAt: null, allDay: false, location: null, category: null,
  createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
  recurrence: null, recurrenceExdates: [], reminderOffsets: [],
};

const WEEKLY_RULE = { freq: { kind: "weekly", interval: 1, days: [4] }, end: { kind: "never" } };

const VALID_PERSON = {
  type: "person", id: "pe1", profileId: "profile1", name: "Marko", kind: "birthday",
  month: 3, day: 14, year: 1990, note: "Voli čaj", createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
};

const VALID_NOTE = {
  type: "note", id: "n1", profileId: "profile1", title: "Beleška", folderId: null, pinned: false,
  cardDeckId: null, createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
};

/** A `note-folder` row as THIS build writes it (ADR-036 added the two preference fields at the 1.7.0 bump, NOTE-002 `defaultView` at 1.17.0). */
const VALID_NOTE_FOLDER = {
  type: "note-folder", id: "nf1", profileId: "profile1", parentId: null, name: "Posao",
  color: "zlato", defaultTemplateId: null, isCaptureDefault: false, defaultView: "list",
  createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
};

const VALID_SUBJECT = {
  type: "subject", id: "s1", profileId: "profile1", name: "Analiza", color: "jade", semester: null,
  archived: false, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
};

const VALID_DECK = {
  type: "deck", id: "dk1", profileId: "profile1", subjectId: "s1", name: "Glava 1",
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
};

const VALID_CARD = {
  type: "card", id: "c1", profileId: "profile1", deckId: "dk1", front: "Q", back: "A",
  sourceNoteId: null, sourceBlockKey: null, due: "2026-01-02T00:00:00.000Z", stability: 1,
  difficulty: 2, elapsedDays: 0, scheduledDays: 1, learningSteps: 0, reps: 0, lapses: 0,
  state: 0, lastReview: null, createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

/**
 * The manifest's `profile.picture` (SET-001, `1.18.0`): absent and null both mean
 * "no picture", a declared one is validated strictly in every era, and a picture
 * whose blob the archive does not carry is a WARNING — the profile restores
 * either way and simply comes back without one.
 */
describe("parseImportArchive — the profile picture", () => {
  const PICTURE_HASH = "c".repeat(64);
  const PICTURE = { hash: PICTURE_HASH, mime: "image/png", sizeBytes: 4096 };

  it("reads null when the key is absent — every pre-1.18.0 archive", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles()));
    expect(result.problems).toEqual([]);
    expect(result.manifest?.profile.picture).toBeNull();
  });

  it("reads null when the key is explicitly null", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ profilePicture: null })));
    expect(result.problems).toEqual([]);
    expect(result.manifest?.profile.picture).toBeNull();
  });

  it("reads a declared picture whose blob the archive carries", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ profilePicture: PICTURE }), {
        blobNames: new Set([PICTURE_HASH]),
      }),
    );
    expect(result.problems).toEqual([]);
    expect(result.manifest?.profile.picture).toEqual(PICTURE);
  });

  it("warns (never refuses) when the picture's blob is missing from the archive", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ profilePicture: PICTURE })));
    expect(result.problems).toEqual([
      {
        severity: "warning",
        code: "missing-blob",
        path: `blobs/${PICTURE_HASH}`,
        detail: "profile1",
      },
    ]);
    expect(result.data).not.toBeNull();
  });

  it("refuses a hash that is not a content address", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ profilePicture: { ...PICTURE, hash: "nope" } })),
    );
    expect(result.problems).toEqual([
      {
        severity: "error",
        code: "invalid-manifest",
        path: "manifest.json",
        detail: "profile.picture.hash",
      },
    ]);
  });

  it("refuses a mime outside the inline-image set", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ profilePicture: { ...PICTURE, mime: "application/pdf" } })),
    );
    expect(result.problems).toEqual([
      {
        severity: "error",
        code: "invalid-manifest",
        path: "manifest.json",
        detail: "profile.picture.mime",
      },
    ]);
  });

  it("refuses a non-positive size", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ profilePicture: { ...PICTURE, sizeBytes: 0 } })),
    );
    expect(result.problems).toEqual([
      {
        severity: "error",
        code: "invalid-manifest",
        path: "manifest.json",
        detail: "profile.picture.sizeBytes",
      },
    ]);
  });

  it("refuses a half-set picture — the nested object is what makes that unrepresentable", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ profilePicture: { hash: PICTURE_HASH } })),
    );
    expect(result.problems).toEqual([
      {
        severity: "error",
        code: "invalid-manifest",
        path: "manifest.json",
        detail: "profile.picture.mime",
      },
    ]);
  });

  it("survives a full write/read round trip through buildExportArchive", () => {
    const input = emptyExportInput();
    input.profile.picture = PICTURE;
    const archive = buildExportArchive(input);
    const result = parseImportArchive(toImportInput(archive));
    expect(result.problems).toEqual([]);
    expect(result.manifest?.profile.picture).toEqual(PICTURE);
  });
});

/**
 * The manifest's `profile.kind` (ADR-058, `1.22.0`): absent means `"personal"` —
 * the only kind any archive written before business profiles existed could be
 * OF — and a declared value is validated strictly against the closed domain in
 * every era (the ADR-028 optional-with-a-default rule, `snoozeDefault`'s own).
 */
describe("parseImportArchive — the profile kind", () => {
  it("reads personal when the key is absent — every pre-1.22.0 archive", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles()));
    expect(result.problems).toEqual([]);
    expect(result.manifest?.profile.kind).toBe("personal");
  });

  it("reads a declared business kind", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ profileKind: "business" })));
    expect(result.problems).toEqual([]);
    expect(result.manifest?.profile.kind).toBe("business");
  });

  it("refuses a kind outside the closed domain — a present key is strict in every era", () => {
    for (const bad of [null, "", "work", "Personal", 1]) {
      const result = parseImportArchive(emptyInputWith(baseFiles({ profileKind: bad })));
      expect(result.problems, JSON.stringify(bad)).toEqual([
        { severity: "error", code: "invalid-manifest", path: "manifest.json", detail: "profile.kind" },
      ]);
      expect(result.data).toBeNull();
    }
  });

  it("survives a full write/read round trip through buildExportArchive", () => {
    const input = emptyExportInput();
    input.profile.kind = "business";
    const archive = buildExportArchive(input);
    const result = parseImportArchive(toImportInput(archive));
    expect(result.problems).toEqual([]);
    expect(result.manifest?.profile.kind).toBe("business");
  });
});

describe("parseImportArchive — one test per problem code", () => {
  it("missing-manifest: manifest.json absent", () => {
    const result = parseImportArchive(emptyInputWith(new Map()));
    expect(result.problems).toEqual([{ severity: "error", code: "missing-manifest", path: "manifest.json" }]);
    expect(result.manifest).toBeNull();
    expect(result.data).toBeNull();
  });

  it("invalid-manifest: not valid JSON", () => {
    const files = baseFiles();
    files.set("manifest.json", "{not json");
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toEqual([{ severity: "error", code: "invalid-manifest", path: "manifest.json" }]);
    expect(result.manifest).toBeNull();
    expect(result.data).toBeNull();
  });

  it("invalid-manifest: missing a required field", () => {
    const files = baseFiles();
    const manifest = JSON.parse(files.get("manifest.json") ?? "{}") as Record<string, unknown>;
    delete manifest.profile;
    files.set("manifest.json", JSON.stringify(manifest));
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toEqual([
      { severity: "error", code: "invalid-manifest", path: "manifest.json", detail: "profile" },
    ]);
    expect(result.manifest).toBeNull();
    expect(result.data).toBeNull();
  });

  // `1.43.0`: the nearest minor strictly ahead of this build's `1.42.0`.
  it("unsupported-schema-version: a newer minor is refused", () => {
    const files = baseFiles({ schemaVersion: "1.43.0" });
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toEqual([
      { severity: "error", code: "unsupported-schema-version", path: "manifest.json", detail: "1.43.0" },
    ]);
    expect(result.data).toBeNull();
  });

  it("missing-data-file: the manifest carries a checksum for a file that is absent", () => {
    const files = baseFiles();
    files.delete("data/tasks.ndjson");
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toContainEqual({ severity: "error", code: "missing-data-file", path: "data/tasks.ndjson" });
    expect(result.data).toBeNull();
  });

  it("checksum-mismatch: a data file's content does not hash to the manifest's recorded checksum", () => {
    const files = baseFiles();
    files.set("data/tasks.ndjson", tasksFile([VALID_TASK]));
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toContainEqual({ severity: "error", code: "checksum-mismatch", path: "data/tasks.ndjson" });
    expect(result.data).toBeNull();
  });

  it("invalid-json: a line that is not valid JSON", () => {
    const files = baseFiles({ fileContents: { "data/tasks.ndjson": "not-json{\n" } });
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toContainEqual({ severity: "error", code: "invalid-json", path: "data/tasks.ndjson", line: 1 });
    expect(result.data).toBeNull();
  });

  // An unknown type cannot come from a newer Nexus — the version gate refuses
  // those outright — so it is corruption, and restoring around it would drop
  // real rows from a backup.
  it("unknown-record-type: an error that refuses the whole restore", () => {
    const files = baseFiles({ fileContents: { "data/tasks.ndjson": ndjson([{ type: "bogus" }]) } });
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toEqual([
      { severity: "error", code: "unknown-record-type", path: "data/tasks.ndjson", line: 1, detail: "bogus" },
    ]);
    expect(result.data).toBeNull();
  });

  it("invalid-record: a known type missing a required field", () => {
    const files = baseFiles({ fileContents: { "data/tasks.ndjson": ndjson([{ type: "task", id: "t1" }]) } });
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 1, detail: "profileId",
    });
    expect(result.data).toBeNull();
  });

  it("invalid-record: a known type inside the wrong file", () => {
    const files = baseFiles({ fileContents: { "data/study.ndjson": ndjson([VALID_TASK]) } });
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/study.ndjson", line: 1, detail: "type",
    });
    expect(result.data).toBeNull();
  });

  it("duplicate-id: two rows sharing the same id in one collection", () => {
    const files = baseFiles({ fileContents: { "data/tasks.ndjson": ndjson([VALID_TASK, VALID_TASK]) } });
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toContainEqual({
      severity: "error", code: "duplicate-id", path: "data/tasks.ndjson", line: 2, detail: "t1",
    });
    expect(result.data).toBeNull();
  });

  it("a restore puts a subtask whose parent the archive lacks at the top level, and says which", () => {
    const task = { ...VALID_TASK, parentId: "ghost" };
    const files = baseFiles({ fileContents: { "data/tasks.ndjson": ndjson([task]) } });
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toContainEqual({
      severity: "warning", code: "unknown-reference", path: "data/tasks.ndjson", line: 1, detail: "parentId=ghost",
    });
    expect(settledOf(result)).toEqual([["task", "kept", "A"]]);
    expect(result.data?.tasks[0]?.parentId).toBeNull();
  });

  it("reference-cycle: two tasks whose parentId chain loops", () => {
    const a = { ...VALID_TASK, id: "a", parentId: "b" };
    const b = { ...VALID_TASK, id: "b", parentId: "a" };
    const files = baseFiles({ fileContents: { "data/tasks.ndjson": ndjson([a, b]) } });
    const result = parseImportArchive(emptyInputWith(files));
    const cycleProblem = result.problems.find((p) => p.code === "reference-cycle");
    expect(cycleProblem).toMatchObject({ severity: "error", path: "data/tasks.ndjson" });
    expect(["a", "b"]).toContain(cycleProblem?.detail);
    expect(result.data).toBeNull();
  });

  it("a restore keeps a card whose note the archive lacks, as a card of its own", () => {
    const card = { ...VALID_CARD, sourceNoteId: "ghost", sourceBlockKey: "blok-1" };
    const files = baseFiles({
      fileContents: { "data/study.ndjson": ndjson([VALID_SUBJECT, VALID_DECK, card]) },
    });
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toContainEqual({
      severity: "warning", code: "unknown-reference", path: "data/study.ndjson", line: 3,
      detail: "sourceNoteId=ghost",
    });
    expect(settledOf(result)).toEqual([["card", "kept", "Q"]]);
    expect(result.data?.cards[0]).toMatchObject({ sourceNoteId: null, sourceBlockKey: null });
  });

  it("invalid-record: a card carrying a source note but no block key to reconcile it against", () => {
    const card = { ...VALID_CARD, sourceNoteId: "n1", sourceBlockKey: null };
    const files = baseFiles({
      fileContents: {
        "data/notes.ndjson": ndjson([VALID_NOTE]),
        "data/study.ndjson": ndjson([VALID_SUBJECT, VALID_DECK, card]),
      },
    });
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/study.ndjson", line: 3,
      detail: "sourceBlockKey",
    });
    expect(result.data).toBeNull();
  });

  it("invalid-record: a cloze card whose ordinal its own template does not contain", () => {
    // The one check no CHECK constraint can make: the archive says "this row
    // asks deletion 3", the template holds one. Restoring it would land a card
    // whose blank nothing can fill, so the grammar is re-run here.
    const card = {
      ...VALID_CARD, kind: "cloze", clozeText: "Glavni grad je {{Beograd}}.", clozeOrdinal: 3,
    };
    const files = baseFiles({
      fileContents: { "data/study.ndjson": ndjson([VALID_SUBJECT, VALID_DECK, card]) },
    });
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/study.ndjson", line: 3,
      detail: "clozeOrdinal",
    });
    expect(result.data).toBeNull();
  });

  it("invalid-ydoc: a note's snapshot bytes do not decode as a Yjs update", () => {
    const files = baseFiles({ fileContents: { "data/notes.ndjson": ndjson([VALID_NOTE]) } });
    const ydocs = new Map<string, Uint8Array>([
      ["data/notes/n1.ydoc", new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])],
    ]);
    const result = parseImportArchive(emptyInputWith(files, { ydocs }));
    expect(result.problems).toContainEqual({ severity: "error", code: "invalid-ydoc", path: "data/notes/n1.ydoc" });
    expect(result.data).toBeNull();
  });

  it("missing-ydoc: a note-version's required snapshot file is absent", () => {
    const version = {
      type: "note-version", noteId: "n1", coveredSeq: 1, title: "Beleška", createdAt: "2026-07-01T00:00:00.000Z",
    };
    const files = baseFiles({ fileContents: { "data/notes.ndjson": ndjson([VALID_NOTE, version]) } });
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toContainEqual({
      severity: "error", code: "missing-ydoc", path: "data/note-versions/n1/1.ydoc",
    });
    expect(result.data).toBeNull();
  });

  it("missing-blob: a warning, and the attachment row still restores", () => {
    const attachment = {
      type: "note-attachment", id: "att1", noteId: "n1", fileName: "slika.png", mime: "image/png",
      sizeBytes: 10, sha256: "a".repeat(64), createdAt: "2026-07-01T00:00:00.000Z",
    };
    const files = baseFiles({ fileContents: { "data/notes.ndjson": ndjson([VALID_NOTE, attachment]) } });
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toEqual([
      { severity: "warning", code: "missing-blob", path: `blobs/${"a".repeat(64)}`, detail: "att1" },
    ]);
    expect(result.data).not.toBeNull();
    expect(result.data?.noteAttachments).toEqual([
      { id: "att1", noteId: "n1", fileName: "slika.png", mime: "image/png", sizeBytes: 10, sha256: "a".repeat(64), createdAt: "2026-07-01T00:00:00.000Z" },
    ]);
  });
});

/**
 * The bound on an identifier, which is the reader's alone to apply.
 *
 * `RestoreStore` writes through prepared statements rather than through each
 * module's validators, and no migration puts a CHECK on an id column past
 * `NOT NULL` — so a `profileId` this file admits is a `profileId` the database
 * gets. Every id here was a bare `nonEmptyStr` until ELEC bounded its own, and
 * ELEC's ids were never the special ones: the hole ran the length of the file.
 *
 * TASK is the sample rather than the subject. The rule lives in one helper
 * (`idStr`), so a test per module would be a test of the same three lines
 * forty-six times; what these check is that the helper is REACHED — on a row's
 * own id, on a foreign key, and on a nullable one.
 */
describe("parseImportArchive — identifiers are bounded (`idStr`)", () => {
  const long = "x".repeat(MAX_ID_LENGTH + 1);

  const refuses = (row: Record<string, unknown>, detail: string) => {
    const files = baseFiles({ fileContents: { "data/tasks.ndjson": tasksFile([row]) } });
    expect(parseImportArchive(emptyInputWith(files)).problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 2, detail,
    });
  };

  it("refuses an over-long id, foreign key and nullable foreign key alike", () => {
    refuses({ ...VALID_TASK, id: long }, "id");
    refuses({ ...VALID_TASK, profileId: long }, "profileId");
    refuses({ ...VALID_TASK, listId: long }, "listId");
    refuses({ ...VALID_TASK, parentId: long }, "parentId");
  });

  /**
   * Refused rather than trimmed, on `trimmedNonEmptyStr`'s terms: nothing in
   * this codebase mints an id with a space on either end, so trimming would
   * forge the key that then fails to resolve instead of naming the bad row.
   */
  it("refuses an id carrying outer whitespace", () => {
    refuses({ ...VALID_TASK, id: " t1" }, "id");
    refuses({ ...VALID_TASK, profileId: "profile1\n" }, "profileId");
  });

  it("accepts an id of exactly the bound, and still refuses an empty one", () => {
    const exact = "x".repeat(MAX_ID_LENGTH);
    const files = baseFiles({
      fileContents: { "data/tasks.ndjson": tasksFile([{ ...VALID_TASK, id: exact }]) },
    });
    expect(parseImportArchive(emptyInputWith(files)).problems).toEqual([]);
    refuses({ ...VALID_TASK, id: "" }, "id");
  });
});

describe("parseImportArchive — task lists and sections (TASK-004 / ADR-029)", () => {
  const VALID_SECTION = {
    type: "task-section", id: "ts1", listId: "tl1", name: "U toku", rank: FIRST_RANK,
    createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
  };

  /** Parses a `data/tasks.ndjson` built from `rows` verbatim — no list prepended, so a test can state exactly what its archive holds. */
  function parseTasksFile(rows: readonly Record<string, unknown>[]) {
    return parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/tasks.ndjson": ndjson(rows) } })),
    );
  }

  it("round-trips a nested list, a section and a task placed in it", () => {
    const child = {
      ...VALID_TASK_LIST, id: "tl2", parentId: "tl1", name: "Posao", isInbox: false,
      defaultView: "kanban", rank: "i1",
    };
    const section = { ...VALID_SECTION, listId: "tl2" };
    const task = { ...VALID_TASK, listId: "tl2", sectionId: "ts1", rank: "hz" };

    const result = parseTasksFile([VALID_TASK_LIST, child, section, task]);
    expect(result.problems).toEqual([]);
    expect(result.data?.taskLists).toEqual([
      {
        id: "tl1", profileId: "profile1", parentId: null, name: "Inbox", isInbox: true,
        defaultView: "list", viewConfig: null, rank: FIRST_RANK, createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z",
      },
      {
        id: "tl2", profileId: "profile1", parentId: "tl1", name: "Posao", isInbox: false,
        defaultView: "kanban", viewConfig: null, rank: "i1", createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ]);
    expect(result.data?.taskSections).toEqual([
      {
        id: "ts1", listId: "tl2", name: "U toku", rank: FIRST_RANK,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ]);
    // A rank with a negative integer part is a legitimate sort key (the rank
    // space's mirror of a prepend walking a position below zero), so it
    // survives verbatim rather than being clamped.
    expect(result.data?.tasks[0]).toMatchObject({ listId: "tl2", sectionId: "ts1", rank: "hz" });
  });

  it("round-trips a list's view config, and reads its absence as no preferences", () => {
    const viewConfig = {
      list: { sort: { field: "dueDate", direction: "asc" }, filters: { status: "todo" } },
      // The column arrangement rides INSIDE the config (ADR-060, `1.24.0`) —
      // section ids here, whose existence is the store's check, not this gate's.
      kanban: { groupBy: "section", hiddenColumns: ["sec-a"], columnOrder: ["sec-b", "sec-a"] },
      cards: { sort: { field: "title", direction: "desc" } },
      calendar: { filters: { priority: "high" } },
    };
    const configured = { ...VALID_TASK_LIST, id: "tl2", isInbox: false, viewConfig };

    const result = parseTasksFile([VALID_TASK_LIST, configured]);
    expect(result.problems).toEqual([]);
    expect(result.data?.taskLists.map((list) => list.viewConfig)).toEqual([null, viewConfig]);
  });

  it("reads an explicit null and an empty view config as no preferences, never as a stored one", () => {
    const result = parseTasksFile([
      { ...VALID_TASK_LIST, viewConfig: null },
      { ...VALID_TASK_LIST, id: "tl2", isInbox: false, viewConfig: {} },
      { ...VALID_TASK_LIST, id: "tl3", isInbox: false, viewConfig: { cards: {} } },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.data?.taskLists.map((list) => list.viewConfig)).toEqual([null, null, null]);
  });

  const BAD_LISTS: { name: string; row: Record<string, unknown>; detail: string }[] = [
    { name: "an empty name", row: { name: "" }, detail: "name" },
    { name: "a view outside migration 038's CHECK", row: { defaultView: "gantt" }, detail: "defaultView" },
    // A PRESENT view config is validated strictly, the `problemSteps` posture:
    // a hand-edited archive must not smuggle a shape into a column with no CHECK.
    { name: "a view config that is not an object", row: { viewConfig: "{}" }, detail: "viewConfig" },
    { name: "a view config naming a view that does not exist", row: { viewConfig: { gantt: {} } }, detail: "viewConfig" },
    { name: "a view config grouping by something outside the set", row: { viewConfig: { kanban: { groupBy: "tag" } } }, detail: "viewConfig" },
    { name: "a view config sorting by a field the schema has not got", row: { viewConfig: { list: { sort: { field: "listId", direction: "asc" } } } }, detail: "viewConfig" },
    { name: "a view config filtering on a status outside the domain", row: { viewConfig: { cards: { filters: { status: "arhiva" } } } }, detail: "viewConfig" },
    // ADR-060 (`1.24.0`): the column keys are the grouping's own vocabulary,
    // and a set hiding EVERY column is not a view — both refused strictly here,
    // exactly as the store's write gate refuses them.
    { name: "a view config hiding a column the grouping has not got", row: { viewConfig: { kanban: { groupBy: "priority", hiddenColumns: ["todo"] } } }, detail: "viewConfig" },
    { name: "a view config hiding every column of the board", row: { viewConfig: { kanban: { hiddenColumns: ["todo", "doing", "done"] } } }, detail: "viewConfig" },
    { name: "a non-boolean isInbox", row: { isInbox: 1 }, detail: "isInbox" },
    // At this era the key is `rank`, not `position` — see the dedicated
    // `writesOrderRanks` era tests below for the full catalogue of malformed
    // shapes; these two just keep this table's own coverage current.
    { name: "a rank that is not a string", row: { rank: 1024 }, detail: "rank" },
    { name: "no rank at all", row: { rank: undefined }, detail: "rank" },
    { name: "a missing timestamp", row: { updatedAt: undefined }, detail: "updatedAt" },
  ];

  for (const { name, row, detail } of BAD_LISTS) {
    it(`refuses a task list with ${name}`, () => {
      const result = parseTasksFile([{ ...VALID_TASK_LIST, ...row }]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 1, detail,
      });
      expect(result.data).toBeNull();
    });
  }

  const BAD_SECTIONS: { name: string; row: Record<string, unknown>; detail: string }[] = [
    { name: "an empty name", row: { name: "" }, detail: "name" },
    { name: "no list to belong to", row: { listId: undefined }, detail: "listId" },
    { name: "a rank that is not a string", row: { rank: 1024 }, detail: "rank" },
  ];

  for (const { name, row, detail } of BAD_SECTIONS) {
    it(`refuses a task section with ${name}`, () => {
      const result = parseTasksFile([VALID_TASK_LIST, { ...VALID_SECTION, ...row }]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 2, detail,
      });
      expect(result.data).toBeNull();
    });
  }

  it("a restore moves a task whose list the archive lacks to the default list", () => {
    const result = parseTasksFile([{ ...VALID_TASK, listId: "ghost" }]);
    expect(result.problems).toContainEqual({
      severity: "warning", code: "unknown-reference", path: "data/tasks.ndjson", line: 1,
      detail: "listId=ghost",
    });
    expect(settledOf(result)).toEqual([["task", "kept", "A"]]);
    expect(result.data?.tasks[0]?.listId).toBeNull();
  });

  it("a restore leaves out a section whose list the archive lacks", () => {
    const result = parseTasksFile([{ ...VALID_SECTION, listId: "ghost" }]);
    expect(result.problems).toContainEqual({
      severity: "warning", code: "unknown-reference", path: "data/tasks.ndjson", line: 1,
      detail: "listId=ghost",
    });
    expect(settledOf(result)).toEqual([["task-section", "left out", "U toku"]]);
  });

  it("refuses a list whose parent chain loops", () => {
    const a = { ...VALID_TASK_LIST, id: "a", parentId: "b", isInbox: false };
    const b = { ...VALID_TASK_LIST, id: "b", parentId: "a", isInbox: false };
    const result = parseTasksFile([a, b]);
    const cycle = result.problems.find((problem) => problem.code === "reference-cycle");
    expect(cycle).toMatchObject({ severity: "error", path: "data/tasks.ndjson" });
    expect(["a", "b"]).toContain(cycle?.detail);
    expect(result.data).toBeNull();
  });

  // The reference no foreign key can express: the section exists, but under a
  // different list, so the task would land under a heading nothing renders.
  it("a restore takes a task out of a section that belongs to another list", () => {
    const otherList = { ...VALID_TASK_LIST, id: "tl2", isInbox: false, rank: "i1" };
    const section = { ...VALID_SECTION, listId: "tl2" };
    const task = { ...VALID_TASK, listId: "tl1", sectionId: "ts1" };

    const result = parseTasksFile([VALID_TASK_LIST, otherList, section, task]);
    expect(result.problems).toContainEqual({
      severity: "warning", code: "unknown-reference", path: "data/tasks.ndjson", line: 4,
      detail: "sectionId=ts1",
    });
    expect(settledOf(result)).toEqual([["task", "kept", "A"]]);
    expect(result.data?.tasks[0]).toMatchObject({ listId: "tl1", sectionId: null });
  });

  it("accepts that very same task once its section is a section of ITS list", () => {
    const result = parseTasksFile([
      VALID_TASK_LIST,
      VALID_SECTION,
      { ...VALID_TASK, listId: "tl1", sectionId: "ts1" },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.data?.tasks[0]?.sectionId).toBe("ts1");
  });

  it("refuses a task-list record filed in the wrong data file", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/notes.ndjson": ndjson([VALID_TASK_LIST]) } })),
    );
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/notes.ndjson", line: 1, detail: "type",
    });
    expect(result.data).toBeNull();
  });

  // --- The 1.3.0 era gate ------------------------------------------------

  /** Parses `rows` under a manifest declaring `schemaVersion` — the one variable each era case below turns. */
  function parseAtVersion(schemaVersion: string, rows: readonly Record<string, unknown>[]) {
    return parseImportArchive(
      emptyInputWith(
        baseFiles({ schemaVersion, fileContents: { "data/tasks.ndjson": ndjson(rows) } }),
      ),
    );
  }

  const {
    listId: _listId,
    sectionId: _sectionId,
    rank: _rank,
    ...TASK_WITHOUT_PLACEMENT
  } = VALID_TASK;

  it("defaults a 1.2.0 archive's task placement, so it restores into the Inbox", () => {
    const result = parseAtVersion("1.2.0", [TASK_WITHOUT_PLACEMENT]);
    expect(result.problems).toEqual([]);
    // Below 1.3 a task has no scope to be ordered within at all (neither
    // `position` nor `rank`), so it gets `FIRST_RANK` rather than a value
    // `orderRank` ever computes — `RestoreStore` re-ranks these in row order.
    expect(result.data?.tasks[0]).toMatchObject({ listId: null, sectionId: null, rank: FIRST_RANK });
  });

  it("refuses that same row at 1.3.0, naming the field the bump made required", () => {
    const result = parseAtVersion("1.3.0", [TASK_WITHOUT_PLACEMENT]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 1, detail: "listId",
    });
    expect(result.data).toBeNull();
  });

  // An explicit `null` is PRESENT, not absent: a 1.3 writer that emitted the key
  // meant it, and "no list" is not a state a task can be in.
  it("refuses an explicit null listId at 1.3.0", () => {
    const result = parseAtVersion("1.3.0", [{ ...VALID_TASK, listId: null }]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 1, detail: "listId",
    });
    expect(result.data).toBeNull();
  });

  // And leniency never weakens a value that IS present, in any era.
  it("validates a present placement strictly at 1.2.0 too", () => {
    const malformed = parseAtVersion("1.2.0", [{ ...TASK_WITHOUT_PLACEMENT, position: "first" }]);
    expect(malformed.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 1, detail: "position",
    });
  });

  // A section without a list is a heading with nothing to head — and at an
  // older era, where `listId` legitimately defaults to null, this is the only
  // check that can catch it.
  it("refuses a 1.2.0 task carrying a sectionId but no listId", () => {
    const result = parseAtVersion("1.2.0", [
      { ...TASK_WITHOUT_PLACEMENT, sectionId: "ts1" },
    ]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 1, detail: "sectionId",
    });
    expect(result.data).toBeNull();
  });

  // --- Order ranks vs positions (migration 062, `writesOrderRanks`) -------
  //
  // Like `writesClozeNumbers`, this flag is about a value CHANGING MEANING
  // rather than merely appearing: the key is present in every era, but below
  // `1.39.0` it is `position`, a sparse integer, and at `1.39.0` and above it
  // is `rank`, a fractional string — `rankForInteger` is the exact, row-local
  // translation between the two. The pre-`1.3.0` case, where a task carries
  // NEITHER key and gets `FIRST_RANK`, is already proved above by the 1.2.0
  // and (in "older eras") the 1.0.0 tests; these cover the two sides
  // `orderRank` itself switches on.

  it("restores a pre-1.39.0 archive's list order intact from its sparse positions", () => {
    const lists = [1024, 2048, 3072].map((position, index) => ({
      ...VALID_TASK_LIST, id: `tl-order${index}`, isInbox: false, position,
    }));
    const result = parseAtVersion("1.38.0", lists);
    expect(result.problems).toEqual([]);
    const ranks = (result.data?.taskLists ?? []).map((list) => list.rank);
    expect(ranks).toHaveLength(3);
    for (const rank of ranks) expect(isRank(rank)).toBe(true);
    for (let i = 1; i < ranks.length; i += 1) expect(ranks[i - 1]! < ranks[i]!).toBe(true);
  });

  // Prepending used to walk the sparse integer sort key below zero — exactly
  // the case `rankForInteger` exists to carry over losslessly.
  it("keeps a pre-1.39.0 archive's order intact across negative and zero positions", () => {
    const lists = [-2048, -1024, 0, 1024].map((position, index) => ({
      ...VALID_TASK_LIST, id: `tl-neg${index}`, isInbox: false, position,
    }));
    const result = parseAtVersion("1.38.0", lists);
    expect(result.problems).toEqual([]);
    const ranks = (result.data?.taskLists ?? []).map((list) => list.rank);
    expect(ranks).toHaveLength(4);
    for (const rank of ranks) expect(isRank(rank)).toBe(true);
    for (let i = 1; i < ranks.length; i += 1) expect(ranks[i - 1]! < ranks[i]!).toBe(true);
  });

  it("converts each of the five ranked row types' position to EXACTLY rankForInteger of it", () => {
    const T = "2026-07-01T00:00:00.000Z";
    const list = { ...VALID_TASK_LIST, id: "tl-conv", position: 1024 };
    const section = { ...VALID_SECTION, id: "sec-conv", listId: "tl-conv", position: -16 };
    const task = { ...VALID_TASK, id: "t-conv", listId: "tl-conv", sectionId: null, position: 500 };
    const set = {
      type: "dashboard-set", id: "set-conv", profileId: "profile1", name: "Konverzija",
      position: -1, createdAt: T, updatedAt: T,
    };
    const widget = {
      type: "dashboard-widget", instanceId: "dw-conv", profileId: "profile1",
      widgetId: "calendar:danas", size: "M", position: 42, config: null,
      createdAt: T, updatedAt: T, setId: null,
    };

    const result = parseImportArchive(
      emptyInputWith(
        baseFiles({
          schemaVersion: "1.38.0",
          fileContents: {
            "data/tasks.ndjson": ndjson([list, section, task]),
            "data/dashboard.ndjson": ndjson([set, widget]),
          },
        }),
      ),
    );

    expect(result.problems).toEqual([]);
    expect(result.data?.taskLists[0]?.rank).toBe(rankForInteger(1024));
    expect(result.data?.taskSections[0]?.rank).toBe(rankForInteger(-16));
    expect(result.data?.tasks[0]?.rank).toBe(rankForInteger(500));
    expect(result.data?.dashboardSets[0]?.rank).toBe(rankForInteger(-1));
    expect(result.data?.dashboardWidgets[0]?.rank).toBe(rankForInteger(42));
  });

  it("takes a 1.39.0+ archive's rank verbatim", () => {
    const result = parseTasksFile([{ ...VALID_TASK_LIST, rank: "i0i" }]);
    expect(result.problems).toEqual([]);
    expect(result.data?.taskLists[0]?.rank).toBe("i0i");
  });

  it("does not read a position key at 1.39.0 and above — a row carrying one but no rank is invalid", () => {
    const { rank: _rank, ...withoutRank } = VALID_TASK_LIST;
    const result = parseTasksFile([{ ...withoutRank, position: 1024 }]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 1, detail: "rank",
    });
    expect(result.data).toBeNull();
  });

  const BAD_RANKS: { name: string; rank: unknown }[] = [
    { name: "uppercase digits", rank: "I0" },
    { name: "the empty string", rank: "" },
    { name: "an integer part cut short", rank: "i" },
    { name: "a number, not a string", rank: 1024 },
    { name: "a trailing zero in the fraction — the non-canonical spelling", rank: "i00" },
    // Looks at first like `normalizeRank`'s territory (a valid-but-uncanonical
    // fraction that would fold down to `"i0i"`), but it is not: its fraction
    // is `"i0"`, which itself ends in a trailing zero — `"i00"`'s own shape,
    // one level in. `orderRank` gates on `isRank` BEFORE it ever calls
    // `normalizeRank`, so this is refused outright, never silently folded.
    { name: '"i0i0" — its fraction also ends in a trailing zero', rank: "i0i0" },
  ];

  for (const { name, rank } of BAD_RANKS) {
    it(`refuses a malformed rank in the new era: ${name}`, () => {
      const result = parseTasksFile([{ ...VALID_TASK_LIST, rank }]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 1, detail: "rank",
      });
      expect(result.data).toBeNull();
    });
  }
});

describe("parseImportArchive — task tags (migration 023)", () => {
  const VALID_TASK_TAG = {
    type: "task-tag", id: "ttag1", profileId: "profile1", name: "posao",
    createdAt: "2026-07-01T00:00:00.000Z",
  };

  const VALID_TASK_TAG_LINK = { type: "task-tag-link", taskId: "t1", tagId: "ttag1" };

  /** Parses a `data/tasks.ndjson` built from `rows` verbatim — the `task-tag` rows here supply their own containers. */
  function parseTasksFile(rows: readonly Record<string, unknown>[]) {
    return parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/tasks.ndjson": ndjson(rows) } })),
    );
  }

  it("round-trips a tag and the task it is attached to", () => {
    const result = parseTasksFile([VALID_TASK_LIST, VALID_TASK_TAG, VALID_TASK, VALID_TASK_TAG_LINK]);
    expect(result.problems).toEqual([]);
    expect(result.data?.taskTags).toEqual([
      { id: "ttag1", profileId: "profile1", name: "posao", createdAt: "2026-07-01T00:00:00.000Z" },
    ]);
    expect(result.data?.taskTagLinks).toEqual([{ taskId: "t1", tagId: "ttag1" }]);
  });

  it("keeps a tag nothing is attached to — an unused label is data, not a dangling row", () => {
    const result = parseTasksFile([VALID_TASK_TAG]);
    expect(result.problems).toEqual([]);
    expect(result.data?.taskTags).toHaveLength(1);
    expect(result.data?.taskTagLinks).toEqual([]);
  });

  const BAD_TAGS: { name: string; row: Record<string, unknown>; detail: string }[] = [
    { name: "an empty name", row: { name: "" }, detail: "name" },
    { name: "no name at all", row: { name: undefined }, detail: "name" },
    { name: "no profile", row: { profileId: undefined }, detail: "profileId" },
    { name: "a malformed createdAt", row: { createdAt: "juče" }, detail: "createdAt" },
  ];

  for (const { name, row, detail } of BAD_TAGS) {
    it(`refuses a task tag with ${name}`, () => {
      const result = parseTasksFile([{ ...VALID_TASK_TAG, ...row }]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 1, detail,
      });
      expect(result.data).toBeNull();
    });
  }

  const BAD_LINKS: { name: string; row: Record<string, unknown>; detail: string }[] = [
    { name: "no task", row: { taskId: undefined }, detail: "taskId" },
    { name: "an empty tag id", row: { tagId: "" }, detail: "tagId" },
  ];

  for (const { name, row, detail } of BAD_LINKS) {
    it(`refuses a task tag link with ${name}`, () => {
      const result = parseTasksFile([
        VALID_TASK_LIST, VALID_TASK_TAG, VALID_TASK, { ...VALID_TASK_TAG_LINK, ...row },
      ]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 4, detail,
      });
      expect(result.data).toBeNull();
    });
  }

  it("refuses two tags sharing an id", () => {
    const result = parseTasksFile([VALID_TASK_TAG, { ...VALID_TASK_TAG, name: "drugo" }]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "duplicate-id", path: "data/tasks.ndjson", line: 2, detail: "ttag1",
    });
    expect(result.data).toBeNull();
  });

  // A link's identity is its PAIR (migration 023's PRIMARY KEY), so that is
  // what the duplicate rule keys on — the `note-tag-link` arrangement.
  it("refuses the same (task, tag) pair twice, keyed by the pair", () => {
    const result = parseTasksFile([
      VALID_TASK_LIST, VALID_TASK_TAG, VALID_TASK, VALID_TASK_TAG_LINK, VALID_TASK_TAG_LINK,
    ]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "duplicate-id", path: "data/tasks.ndjson", line: 5,
      detail: "taskId=t1,tagId=ttag1",
    });
    expect(result.data).toBeNull();
  });

  it("accepts one task under two tags and one tag over two tasks", () => {
    const secondTag = { ...VALID_TASK_TAG, id: "ttag2", name: "kasnije" };
    const secondTask = { ...VALID_TASK, id: "t2" };
    const result = parseTasksFile([
      VALID_TASK_LIST, VALID_TASK_TAG, secondTag, VALID_TASK, secondTask,
      VALID_TASK_TAG_LINK,
      { ...VALID_TASK_TAG_LINK, tagId: "ttag2" },
      { ...VALID_TASK_TAG_LINK, taskId: "t2" },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.data?.taskTagLinks).toEqual([
      { taskId: "t1", tagId: "ttag1" },
      { taskId: "t1", tagId: "ttag2" },
      { taskId: "t2", tagId: "ttag1" },
    ]);
  });

  it("a restore leaves out a tag link whose task the archive lacks", () => {
    const result = parseTasksFile([VALID_TASK_TAG, { ...VALID_TASK_TAG_LINK, taskId: "ghost" }]);
    expect(result.problems).toContainEqual({
      severity: "warning", code: "unknown-reference", path: "data/tasks.ndjson", line: 2,
      detail: "taskId=ghost",
    });
    expect(settledOf(result)).toEqual([["task-tag-link", "left out", null]]);
  });

  it("a restore leaves out a tag link whose tag the archive lacks", () => {
    const result = parseTasksFile([
      VALID_TASK_LIST, VALID_TASK, { ...VALID_TASK_TAG_LINK, tagId: "ghost" },
    ]);
    expect(result.problems).toContainEqual({
      severity: "warning", code: "unknown-reference", path: "data/tasks.ndjson", line: 3,
      detail: "tagId=ghost",
    });
    expect(settledOf(result)).toEqual([["task-tag-link", "left out", null]]);
  });

  // A task tag is not a note tag: the two live in different files, and a row in
  // the wrong one is a damaged archive rather than something to accept quietly.
  it("refuses a task-tag record filed in the notes file", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/notes.ndjson": ndjson([VALID_TASK_TAG]) } })),
    );
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/notes.ndjson", line: 1, detail: "type",
    });
    expect(result.data).toBeNull();
  });

  it("refuses a note-tag record filed in the tasks file", () => {
    const noteTag = {
      type: "note-tag", id: "ntag1", profileId: "profile1", name: "posao",
      createdAt: "2026-07-01T00:00:00.000Z",
    };
    const result = parseTasksFile([noteTag]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 1, detail: "type",
    });
    expect(result.data).toBeNull();
  });
});

describe("parseImportArchive — card kind (STUDY-006 / ADR-042)", () => {
  /** Parses one card row alongside the subject and deck it needs; returns the parsed card and the problems. */
  function parseCardRow(overrides: Record<string, unknown>) {
    const files = baseFiles({
      fileContents: {
        "data/study.ndjson": ndjson([VALID_SUBJECT, VALID_DECK, { ...VALID_CARD, ...overrides }]),
      },
    });
    return parseImportArchive(emptyInputWith(files));
  }

  const cardDetails = (result: ReturnType<typeof parseCardRow>): (string | undefined)[] =>
    result.problems.filter((problem) => problem.code === "invalid-record").map((p) => p.detail);

  it("defaults an absent kind to basic — no era flag needed for an optional-with-a-default", () => {
    // `VALID_CARD` carries no `kind` at all: exactly a pre-ADR-042 archive's row.
    const result = parseCardRow({});
    expect(result.problems).toEqual([]);
    expect(result.data?.cards[0]).toMatchObject({
      kind: "basic",
      clozeText: null,
      clozeOrdinal: null,
    });
  });

  it("accepts a fully-formed cloze card and keeps its template and number", () => {
    const result = parseCardRow({
      kind: "cloze",
      clozeText: "Glavni grad je {{Beograd}}.",
      clozeOrdinal: 1,
    });
    expect(result.problems).toEqual([]);
    expect(result.data?.cards[0]).toMatchObject({
      kind: "cloze",
      clozeText: "Glavni grad je {{Beograd}}.",
      clozeOrdinal: 1,
    });
  });

  it("takes a labelled template's number verbatim, wherever the run sits", () => {
    const result = parseCardRow({
      kind: "cloze",
      clozeText: "{{c9::Beograd}} je glavni grad.",
      clozeOrdinal: 9,
    });
    expect(result.problems).toEqual([]);
    expect(result.data?.cards[0]).toMatchObject({ clozeOrdinal: 9 });
  });

  it("accepts an explicitly-basic card that spells both cloze fields as null", () => {
    const result = parseCardRow({ kind: "basic", clozeText: null, clozeOrdinal: null });
    expect(result.problems).toEqual([]);
    expect(result.data?.cards[0]).toMatchObject({ kind: "basic" });
  });

  it("refuses a kind outside the closed set — a present key is strict in every era", () => {
    expect(cardDetails(parseCardRow({ kind: "bogus" }))).toEqual(["kind"]);
    expect(cardDetails(parseCardRow({ kind: null }))).toEqual(["kind"]);
    expect(cardDetails(parseCardRow({ kind: 7 }))).toEqual(["kind"]);
  });

  it("refuses a cloze card missing either half of the pair", () => {
    expect(cardDetails(parseCardRow({ kind: "cloze", clozeOrdinal: 1 }))).toEqual(["clozeText"]);
    expect(cardDetails(parseCardRow({ kind: "cloze", clozeText: "{{A}}" }))).toEqual([
      "clozeOrdinal",
    ]);
  });

  it("refuses a basic card carrying either half of the pair", () => {
    expect(cardDetails(parseCardRow({ clozeText: "{{A}}" }))).toEqual(["clozeText"]);
    expect(cardDetails(parseCardRow({ clozeOrdinal: 1 }))).toEqual(["clozeOrdinal"]);
  });

  it("refuses a malformed clozeText or clozeOrdinal", () => {
    expect(cardDetails(parseCardRow({ kind: "cloze", clozeText: "", clozeOrdinal: 1 }))).toEqual([
      "clozeText",
    ]);
    expect(
      cardDetails(parseCardRow({ kind: "cloze", clozeText: "{{A}}", clozeOrdinal: -1 })),
    ).toEqual(["clozeOrdinal"]);
    expect(
      cardDetails(parseCardRow({ kind: "cloze", clozeText: "{{A}}", clozeOrdinal: 0.5 })),
    ).toEqual(["clozeOrdinal"]);
  });

  it("refuses a cloze template with no deletion at all — number 1 names nothing in it", () => {
    expect(
      cardDetails(parseCardRow({ kind: "cloze", clozeText: "obična rečenica", clozeOrdinal: 1 })),
    ).toEqual(["clozeOrdinal"]);
  });

  it("refuses ordinal 0 at this era — a deletion NUMBER is 1-based (ADR-068)", () => {
    expect(
      cardDetails(parseCardRow({ kind: "cloze", clozeText: "{{A}}", clozeOrdinal: 0 })),
    ).toEqual(["clozeOrdinal"]);
  });

  // --- Deletion numbers vs positions (ADR-068, `writesClozeNumbers`) -------
  //
  // The one era flag about a field's MEANING rather than its presence: nothing
  // in the row itself can tell a 0-based position from a 1-based number, so the
  // declared version is the only thing that can.

  /** The same row read at an explicit schema version, so an era can be chosen. */
  function parseCardRowAt(schemaVersion: string, overrides: Record<string, unknown>) {
    const files = baseFiles({
      schemaVersion,
      fileContents: {
        "data/study.ndjson": ndjson([VALID_SUBJECT, VALID_DECK, { ...VALID_CARD, ...overrides }]),
      },
    });
    return parseImportArchive(emptyInputWith(files));
  }

  it("upgrades a pre-1.26.0 archive's 0-based position to the deletion's number", () => {
    const cloze = { kind: "cloze", clozeText: "{{A}} i {{B}}" };
    expect(
      parseCardRowAt("1.25.0", { ...cloze, clozeOrdinal: 0 }).data?.cards[0]?.clozeOrdinal,
    ).toBe(1);
    expect(
      parseCardRowAt("1.25.0", { ...cloze, clozeOrdinal: 1 }).data?.cards[0]?.clozeOrdinal,
    ).toBe(2);
  });

  it("checks the UPGRADED number against the template, not the raw one", () => {
    // Position 1 of a one-deletion text is nothing — and so is number 2.
    const details = parseCardRowAt("1.25.0", {
      kind: "cloze",
      clozeText: "{{A}}",
      clozeOrdinal: 1,
    })
      .problems.filter((problem) => problem.code === "invalid-record")
      .map((problem) => problem.detail);
    expect(details).toEqual(["clozeOrdinal"]);
  });

  it("takes a 1.26.0 archive's number verbatim — no +1 anywhere", () => {
    expect(
      parseCardRowAt("1.26.0", {
        kind: "cloze",
        clozeText: "{{A}} i {{B}}",
        clozeOrdinal: 2,
      }).data?.cards[0]?.clozeOrdinal,
    ).toBe(2);
  });

  it("leaves a basic card's null ordinal null in either era", () => {
    expect(parseCardRowAt("1.25.0", {}).data?.cards[0]?.clozeOrdinal).toBeNull();
    expect(parseCardRowAt("1.25.0", { clozeOrdinal: null }).data?.cards[0]?.clozeOrdinal).toBeNull();
  });

  // --- Problem steps (ADR-046) ---------------------------------------------

  it("defaults an absent problemSteps to null — no era flag, exactly like kind", () => {
    // `VALID_CARD` carries no `problemSteps` at all: exactly a pre-ADR-046 row.
    const result = parseCardRow({});
    expect(result.problems).toEqual([]);
    expect(result.data?.cards[0]).toMatchObject({ problemSteps: null });
  });

  it("accepts a problem card: a BASIC card that also carries its worked solution", () => {
    const result = parseCardRow({ kind: "basic", problemSteps: "prvi\n--\ndrugi" });
    expect(result.problems).toEqual([]);
    expect(result.data?.cards[0]).toMatchObject({
      kind: "basic",
      problemSteps: "prvi\n--\ndrugi",
      clozeText: null,
    });
  });

  it("treats an explicit null as no worked solution", () => {
    const result = parseCardRow({ problemSteps: null });
    expect(result.problems).toEqual([]);
    expect(result.data?.cards[0]).toMatchObject({ problemSteps: null });
  });

  it("refuses steps on a cloze card — its back already has a source", () => {
    expect(
      cardDetails(
        parseCardRow({ kind: "cloze", clozeText: "{{A}}", clozeOrdinal: 1, problemSteps: "korak" }),
      ),
    ).toEqual(["problemSteps"]);
  });

  it("refuses empty, untrimmed, over-cap and non-string steps", () => {
    expect(cardDetails(parseCardRow({ problemSteps: "" }))).toEqual(["problemSteps"]);
    expect(cardDetails(parseCardRow({ problemSteps: " korak " }))).toEqual(["problemSteps"]);
    expect(cardDetails(parseCardRow({ problemSteps: "x".repeat(10_001) }))).toEqual([
      "problemSteps",
    ]);
    expect(cardDetails(parseCardRow({ problemSteps: 7 }))).toEqual(["problemSteps"]);
  });
});

describe("parseImportArchive — task attachments (migration 024)", () => {
  const SHA = "f".repeat(64);

  const VALID_TASK_ATTACHMENT = {
    type: "task-attachment", id: "tatt1", taskId: "t1", fileName: "ugovor.pdf",
    mime: "application/pdf", sizeBytes: 2048, sha256: SHA,
    createdAt: "2026-07-01T00:00:00.000Z",
  };

  /** Parses a `data/tasks.ndjson` built from `rows` verbatim, with `blobNames` standing in for what the zip actually carries. */
  function parseTasksFile(
    rows: readonly Record<string, unknown>[],
    blobNames: ReadonlySet<string> = new Set([SHA]),
  ) {
    return parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/tasks.ndjson": ndjson(rows) } }), {
        blobNames,
      }),
    );
  }

  it("round-trips an attachment on the task it hangs off", () => {
    const result = parseTasksFile([VALID_TASK_LIST, VALID_TASK, VALID_TASK_ATTACHMENT]);
    expect(result.problems).toEqual([]);
    expect(result.data?.taskAttachments).toEqual([
      {
        id: "tatt1", taskId: "t1", fileName: "ugovor.pdf", mime: "application/pdf",
        sizeBytes: 2048, sha256: SHA, createdAt: "2026-07-01T00:00:00.000Z",
      },
    ]);
  });

  const BAD_ROWS: { name: string; row: Record<string, unknown>; detail: string }[] = [
    { name: "no id", row: { id: undefined }, detail: "id" },
    { name: "no task", row: { taskId: undefined }, detail: "taskId" },
    { name: "an empty file name", row: { fileName: "" }, detail: "fileName" },
    { name: "no mime", row: { mime: undefined }, detail: "mime" },
    // Migration 024's own CHECK, mirrored here: a zero-byte "attachment" is not a file.
    { name: "a sizeBytes of zero", row: { sizeBytes: 0 }, detail: "sizeBytes" },
    { name: "a fractional sizeBytes", row: { sizeBytes: 1.5 }, detail: "sizeBytes" },
    { name: "an empty sha256", row: { sha256: "" }, detail: "sha256" },
    { name: "a malformed createdAt", row: { createdAt: "juče" }, detail: "createdAt" },
    // `RestoreStore` writes this row with prepared statements rather than
    // through `TaskAttachmentStore.add`, so the store's three rules about a
    // file's name and type reach an archive only if this reader states them.
    // The separator is the one that is not hygiene: the name is what the app
    // offers as a download name, so a `..\` in it is a traversal the archive
    // proposed and the user accepted.
    { name: "a file name carrying a path separator", row: { fileName: "..\\etc\\passwd" }, detail: "fileName" },
    { name: "a file name longer than the column allows", row: { fileName: `${"x".repeat(256)}.pdf` }, detail: "fileName" },
    { name: "a mime that is not a media type", row: { mime: "pdf" }, detail: "mime" },
    // The blob store names a FILE by this, and `blobs/<name>` has to spell it.
    { name: "a sha256 that is not 64 hex characters", row: { sha256: "F".repeat(64) }, detail: "sha256" },
  ];

  for (const { name, row, detail } of BAD_ROWS) {
    it(`refuses a task attachment with ${name}`, () => {
      const result = parseTasksFile([
        VALID_TASK_LIST, VALID_TASK, { ...VALID_TASK_ATTACHMENT, ...row },
      ]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 3, detail,
      });
      expect(result.data).toBeNull();
    });
  }

  it("refuses two attachments sharing an id", () => {
    const result = parseTasksFile([
      VALID_TASK_LIST, VALID_TASK, VALID_TASK_ATTACHMENT, VALID_TASK_ATTACHMENT,
    ]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "duplicate-id", path: "data/tasks.ndjson", line: 4, detail: "tatt1",
    });
    expect(result.data).toBeNull();
  });

  it("a restore leaves out an attachment whose task the archive lacks", () => {
    const result = parseTasksFile([{ ...VALID_TASK_ATTACHMENT, taskId: "ghost" }]);
    expect(result.problems).toContainEqual({
      severity: "warning", code: "unknown-reference", path: "data/tasks.ndjson", line: 1,
      detail: "taskId=ghost",
    });
    expect(settledOf(result)).toEqual([["task-attachment", "left out", "ugovor.pdf"]]);
  });

  // Rule 8: a lost file is a warning, never a refusal — the row still restores,
  // and the restore preview is what tells the user how many files did not.
  it("warns (but still parses) when the archive carries no blob for the row", () => {
    const result = parseTasksFile([VALID_TASK_LIST, VALID_TASK, VALID_TASK_ATTACHMENT], new Set());
    expect(result.problems).toEqual([
      { severity: "warning", code: "missing-blob", path: `blobs/${SHA}`, detail: "tatt1" },
    ]);
    expect(result.data?.taskAttachments).toHaveLength(1);
  });

  it("refuses a task-attachment record filed in the notes file", () => {
    const result = parseImportArchive(
      emptyInputWith(
        baseFiles({ fileContents: { "data/notes.ndjson": ndjson([VALID_TASK_ATTACHMENT]) } }),
      ),
    );
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/notes.ndjson", line: 1, detail: "type",
    });
    expect(result.data).toBeNull();
  });
});

describe("parseImportArchive — the retention of one subject or deck (migration 094)", () => {
  const parsed = (retention: Record<string, unknown>) => {
    const rows = [{ ...VALID_SUBJECT, ...retention }, { ...VALID_DECK, ...retention }];
    const { data, problems } = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/study.ndjson": ndjson(rows) } })),
    );
    return { problems, retentions: data && [...data.subjects, ...data.decks].map(({ targetRetention }) => targetRetention) };
  };

  it("is read where the archive has one", () => {
    for (const targetRetention of [0.7, 0.835, 0.97]) {
      expect(parsed({ targetRetention })).toEqual({ problems: [], retentions: [targetRetention, targetRetention] });
    }
  });

  it("is none where the archive says none, or nothing, as an older one does", () => {
    for (const retention of [{ targetRetention: null }, {}]) {
      expect(parsed(retention)).toEqual({ problems: [], retentions: [null, null] });
    }
  });

  it("is refused outside the range that the tables accept", () => {
    for (const targetRetention of [0.69, 0.98, 0, 1, "0.9", ""]) {
      const { problems, retentions } = parsed({ targetRetention });
      expect(retentions).toBeNull();
      expect(problems).toMatchObject([1, 2].map((line) => ({ code: "invalid-record", line, detail: "targetRetention" })));
    }
  });
});

describe("parseImportArchive — study settings (migration 034 / STUDY-007)", () => {
  const VALID_STUDY_SETTINGS = {
    type: "study-settings", profileId: "profile1", targetRetention: 0.9,
    newPerDay: 20, maxReviewsPerDay: 200,
  };

  function parseStudyFile(rows: readonly Record<string, unknown>[]) {
    return parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/study.ndjson": ndjson(rows) } })),
    );
  }

  function studyProblem(detail: string) {
    return {
      severity: "error", code: "invalid-record", path: "data/study.ndjson", line: 1, detail,
    };
  }

  it("round-trips the retention and both daily caps", () => {
    const result = parseStudyFile([VALID_STUDY_SETTINGS]);
    expect(result.problems).toEqual([]);
    expect(result.data?.studySettings).toEqual([
      { profileId: "profile1", targetRetention: 0.9, newPerDay: 20, maxReviewsPerDay: 200 },
    ]);
  });

  it("keeps a null review cap as null — that is how 'no cap at all' is said", () => {
    const result = parseStudyFile([{ ...VALID_STUDY_SETTINGS, maxReviewsPerDay: null }]);
    expect(result.problems).toEqual([]);
    expect(result.data?.studySettings[0]?.maxReviewsPerDay).toBeNull();
  });

  it("accepts both ends of the retention window and refuses either side of them", () => {
    for (const targetRetention of [0.7, 0.97, 0.835]) {
      expect(parseStudyFile([{ ...VALID_STUDY_SETTINGS, targetRetention }]).problems).toEqual([]);
    }
    for (const targetRetention of [0.69, 0.98, 0, 1, "0.9"]) {
      const result = parseStudyFile([{ ...VALID_STUDY_SETTINGS, targetRetention }]);
      expect(result.problems).toContainEqual(studyProblem("targetRetention"));
      expect(result.data).toBeNull();
    }
  });

  it("accepts 0..100 new cards a day and refuses anything outside, or fractional", () => {
    for (const newPerDay of [0, 100]) {
      expect(parseStudyFile([{ ...VALID_STUDY_SETTINGS, newPerDay }]).problems).toEqual([]);
    }
    for (const newPerDay of [-1, 101, 2.5, null]) {
      const result = parseStudyFile([{ ...VALID_STUDY_SETTINGS, newPerDay }]);
      expect(result.problems).toContainEqual(studyProblem("newPerDay"));
      expect(result.data).toBeNull();
    }
  });

  it("accepts 1..1000 reviews a day and refuses zero — a cap of nothing is not a cap", () => {
    for (const maxReviewsPerDay of [1, 1000]) {
      expect(parseStudyFile([{ ...VALID_STUDY_SETTINGS, maxReviewsPerDay }]).problems).toEqual([]);
    }
    for (const maxReviewsPerDay of [0, -1, 1001, 10.5]) {
      const result = parseStudyFile([{ ...VALID_STUDY_SETTINGS, maxReviewsPerDay }]);
      expect(result.problems).toContainEqual(studyProblem("maxReviewsPerDay"));
      expect(result.data).toBeNull();
    }
  });

  it("refuses a row missing any of the three, or its profile", () => {
    for (const [field, row] of [
      ["profileId", { profileId: undefined }],
      ["targetRetention", { targetRetention: undefined }],
      ["newPerDay", { newPerDay: undefined }],
      ["maxReviewsPerDay", { maxReviewsPerDay: undefined }],
    ] as const) {
      const result = parseStudyFile([{ ...VALID_STUDY_SETTINGS, ...row }]);
      expect(result.problems).toContainEqual(studyProblem(field));
      expect(result.data).toBeNull();
    }
  });

  // One row per profile is migration 034's PRIMARY KEY, so the profile id IS the
  // row's identity — the same rule `dashboard-settings` lives under.
  it("refuses two rows for the same profile", () => {
    const result = parseStudyFile([
      VALID_STUDY_SETTINGS,
      { ...VALID_STUDY_SETTINGS, newPerDay: 5 },
    ]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "duplicate-id", path: "data/study.ndjson", line: 2,
      detail: "profile1",
    });
    expect(result.data).toBeNull();
  });

  it("refuses a study-settings record filed in another data file", () => {
    const result = parseImportArchive(
      emptyInputWith(
        baseFiles({ fileContents: { "data/notes.ndjson": ndjson([VALID_STUDY_SETTINGS]) } }),
      ),
    );
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/notes.ndjson", line: 1, detail: "type",
    });
    expect(result.data).toBeNull();
  });
});

describe("parseImportArchive — calendar settings (migration 042 / ADR-054)", () => {
  const VALID_CALENDAR_SETTINGS = {
    type: "calendar-settings", profileId: "profile1",
    semesterStart: "2026-10-01", semesterEnd: "2027-01-31",
  };

  function parseCalendarFile(rows: readonly Record<string, unknown>[]) {
    return parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/calendar.ndjson": ndjson(rows) } })),
    );
  }

  function calendarProblem(detail: string) {
    return {
      severity: "error", code: "invalid-record", path: "data/calendar.ndjson", line: 1, detail,
    };
  }

  it("round-trips the term's two dates", () => {
    const result = parseCalendarFile([VALID_CALENDAR_SETTINGS]);
    expect(result.problems).toEqual([]);
    expect(result.data?.calendarSettings).toEqual([
      { profileId: "profile1", semesterStart: "2026-10-01", semesterEnd: "2027-01-31" },
    ]);
  });

  it("round-trips the both-null pair — that is how 'no term set' is said", () => {
    const result = parseCalendarFile([
      { ...VALID_CALENDAR_SETTINGS, semesterStart: null, semesterEnd: null },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.data?.calendarSettings).toEqual([
      { profileId: "profile1", semesterStart: null, semesterEnd: null },
    ]);
  });

  it("accepts a one-day term — equality is inside the closed range", () => {
    const result = parseCalendarFile([
      { ...VALID_CALENDAR_SETTINGS, semesterEnd: "2026-10-01" },
    ]);
    expect(result.problems).toEqual([]);
  });

  // The store's own pair rule (a term with one edge means nothing), restated
  // here so a half-set pair is a named `invalid-record` rather than a raw
  // SQLite constraint error inside the restore transaction.
  it("refuses a half-set pair, naming the null half", () => {
    const startOnly = parseCalendarFile([{ ...VALID_CALENDAR_SETTINGS, semesterEnd: null }]);
    expect(startOnly.problems).toContainEqual(calendarProblem("semesterEnd"));
    expect(startOnly.data).toBeNull();

    const endOnly = parseCalendarFile([{ ...VALID_CALENDAR_SETTINGS, semesterStart: null }]);
    expect(endOnly.problems).toContainEqual(calendarProblem("semesterEnd"));
    expect(endOnly.data).toBeNull();
  });

  it("refuses a start after its end", () => {
    const result = parseCalendarFile([
      { ...VALID_CALENDAR_SETTINGS, semesterStart: "2027-02-01", semesterEnd: "2026-10-01" },
    ]);
    expect(result.problems).toContainEqual(calendarProblem("semesterEnd"));
    expect(result.data).toBeNull();
  });

  it("refuses a value that is not a real calendar day, shaped or not", () => {
    for (const semesterStart of ["2026-02-30", "oktobar", "2026-13-01", 20261001, undefined]) {
      const result = parseCalendarFile([{ ...VALID_CALENDAR_SETTINGS, semesterStart }]);
      expect(result.problems).toContainEqual(calendarProblem("semesterStart"));
      expect(result.data).toBeNull();
    }
  });

  it("refuses a row missing its profile", () => {
    const result = parseCalendarFile([{ ...VALID_CALENDAR_SETTINGS, profileId: undefined }]);
    expect(result.problems).toContainEqual(calendarProblem("profileId"));
    expect(result.data).toBeNull();
  });

  // One row per profile is migration 042's PRIMARY KEY, so the profile id IS
  // the row's identity — the same rule `study-settings` lives under.
  it("refuses two rows for the same profile", () => {
    const result = parseCalendarFile([
      VALID_CALENDAR_SETTINGS,
      { ...VALID_CALENDAR_SETTINGS, semesterStart: null, semesterEnd: null },
    ]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "duplicate-id", path: "data/calendar.ndjson", line: 2,
      detail: "profile1",
    });
    expect(result.data).toBeNull();
  });

  it("refuses a calendar-settings record filed in another data file", () => {
    const result = parseImportArchive(
      emptyInputWith(
        baseFiles({ fileContents: { "data/study.ndjson": ndjson([VALID_CALENDAR_SETTINGS]) } }),
      ),
    );
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/study.ndjson", line: 1, detail: "type",
    });
    expect(result.data).toBeNull();
  });
});

describe("parseImportArchive — dashboard settings (migration 030 / ADR-041)", () => {
  const HASH = "a".repeat(64);

  const VALID_DASHBOARD = {
    type: "dashboard-settings", profileId: "profile1", backgroundHash: HASH,
    backgroundMime: "image/png", backgroundSizeBytes: 4096, backgroundDim: 40,
  };

  /** Parses a `data/dashboard.ndjson` built from `rows`, with `blobNames` holding the background so the happy path carries no warning. */
  function parseDashboardFile(
    rows: readonly Record<string, unknown>[],
    blobNames: ReadonlySet<string> = new Set([HASH]),
  ) {
    return parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/dashboard.ndjson": ndjson(rows) } }), {
        blobNames,
      }),
    );
  }

  it("round-trips a background and its dim", () => {
    const result = parseDashboardFile([VALID_DASHBOARD]);
    expect(result.problems).toEqual([]);
    expect(result.data?.dashboardSettings).toEqual([
      {
        profileId: "profile1", backgroundHash: HASH, backgroundMime: "image/png",
        backgroundSizeBytes: 4096, backgroundDim: 40, activeSetId: null,
      },
    ]);
  });

  it("round-trips a dim with no background at all — the shape a profile that only moved the slider has", () => {
    const result = parseDashboardFile([
      {
        type: "dashboard-settings", profileId: "profile1", backgroundHash: null,
        backgroundMime: null, backgroundSizeBytes: null, backgroundDim: 0,
      },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.data?.dashboardSettings).toEqual([
      {
        profileId: "profile1", backgroundHash: null, backgroundMime: null,
        backgroundSizeBytes: null, backgroundDim: 0, activeSetId: null,
      },
    ]);
  });

  it("accepts both ends of the dim range and refuses either side of them", () => {
    for (const backgroundDim of [0, 90]) {
      expect(parseDashboardFile([{ ...VALID_DASHBOARD, backgroundDim }]).problems).toEqual([]);
    }
    for (const backgroundDim of [-1, 91, 12.5]) {
      const result = parseDashboardFile([{ ...VALID_DASHBOARD, backgroundDim }]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/dashboard.ndjson", line: 1,
        detail: "backgroundDim",
      });
      expect(result.data).toBeNull();
    }
  });

  it("accepts every inline image format and refuses anything else", () => {
    for (const backgroundMime of ["image/png", "image/jpeg", "image/gif", "image/webp"]) {
      expect(parseDashboardFile([{ ...VALID_DASHBOARD, backgroundMime }]).problems).toEqual([]);
    }
    for (const backgroundMime of ["image/svg+xml", "application/pdf", "application/octet-stream"]) {
      const result = parseDashboardFile([{ ...VALID_DASHBOARD, backgroundMime }]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/dashboard.ndjson", line: 1,
        detail: "backgroundMime",
      });
      expect(result.data).toBeNull();
    }
  });

  const BAD_ROWS: { name: string; row: Record<string, unknown>; detail: string }[] = [
    { name: "no profile", row: { profileId: undefined }, detail: "profileId" },
    { name: "a hash that is not a sha256", row: { backgroundHash: "nope" }, detail: "backgroundHash" },
    { name: "an uppercase hash", row: { backgroundHash: "A".repeat(64) }, detail: "backgroundHash" },
    { name: "a hash with no mime", row: { backgroundMime: null }, detail: "backgroundMime" },
    { name: "a mime with no hash", row: { backgroundHash: null }, detail: "backgroundMime" },
    { name: "a hash with no size", row: { backgroundSizeBytes: null }, detail: "backgroundSizeBytes" },
    { name: "a zero size", row: { backgroundSizeBytes: 0 }, detail: "backgroundSizeBytes" },
    { name: "no dim at all", row: { backgroundDim: undefined }, detail: "backgroundDim" },
  ];

  for (const { name, row, detail } of BAD_ROWS) {
    it(`refuses a dashboard row with ${name}`, () => {
      const result = parseDashboardFile([{ ...VALID_DASHBOARD, ...row }]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/dashboard.ndjson", line: 1, detail,
      });
      expect(result.data).toBeNull();
    });
  }

  // One row per profile is migration 030's PRIMARY KEY, so the profile id IS
  // the row's identity — two rows for one profile is a duplicate, not a merge.
  it("refuses two rows for the same profile", () => {
    const result = parseDashboardFile([VALID_DASHBOARD, { ...VALID_DASHBOARD, backgroundDim: 10 }]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "duplicate-id", path: "data/dashboard.ndjson", line: 2,
      detail: "profile1",
    });
    expect(result.data).toBeNull();
  });

  // A background is a blob on the same terms an attachment is: losing it costs
  // the picture, never the whole archive.
  it("warns, but still restores, when the archive lacks the background blob", () => {
    const result = parseDashboardFile([VALID_DASHBOARD], new Set());
    expect(result.problems).toEqual([
      { severity: "warning", code: "missing-blob", path: `blobs/${HASH}`, detail: "profile1" },
    ]);
    expect(result.data?.dashboardSettings).toHaveLength(1);
  });

  it("refuses a dashboard record filed in another data file", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/notes.ndjson": ndjson([VALID_DASHBOARD]) } })),
    );
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/notes.ndjson", line: 1, detail: "type",
    });
    expect(result.data).toBeNull();
  });
});

describe("parseImportArchive — dashboard widgets (migration 032 / ADR-045)", () => {
  const T = "2026-07-31T09:00:00.000Z";

  const VALID_WIDGET = {
    type: "dashboard-widget", instanceId: "dw1", profileId: "profile1",
    widgetId: "calendar:danas", size: "M", rank: FIRST_RANK, config: null,
    createdAt: T, updatedAt: T,
  };

  function parseWidgetFile(rows: readonly Record<string, unknown>[]) {
    return parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/dashboard.ndjson": ndjson(rows) } })),
    );
  }

  it("round-trips a placement", () => {
    const result = parseWidgetFile([VALID_WIDGET]);
    expect(result.problems).toEqual([]);
    expect(result.data?.dashboardWidgets).toEqual([
      {
        instanceId: "dw1", profileId: "profile1", widgetId: "calendar:danas", size: "M",
        rank: FIRST_RANK, config: null, createdAt: T, updatedAt: T, setId: null,
      },
    ]);
  });

  it("accepts every size preset and refuses anything else", () => {
    for (const size of ["S", "M", "L"]) {
      expect(parseWidgetFile([{ ...VALID_WIDGET, size }]).problems).toEqual([]);
    }
    for (const size of ["XL", "m", "", 3]) {
      const result = parseWidgetFile([{ ...VALID_WIDGET, size }]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/dashboard.ndjson", line: 1,
        detail: "size",
      });
      expect(result.data).toBeNull();
    }
  });

  // A rank is a sort key relative to its scope, never a count — one with a
  // negative integer part (the rank space's mirror of a prepend walking a
  // position below zero) is exactly as legitimate as any other.
  it("accepts a rank with a negative integer part and refuses a malformed one", () => {
    expect(parseWidgetFile([{ ...VALID_WIDGET, rank: "hz" }]).problems).toEqual([]);
    const result = parseWidgetFile([{ ...VALID_WIDGET, rank: "I0" }]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/dashboard.ndjson", line: 1,
      detail: "rank",
    });
  });

  // Nothing interprets a widget's config yet, but the column is documented as
  // JSON and an archive is the one way text could reach it unvetted.
  it("accepts config that parses as JSON and refuses text that does not", () => {
    for (const config of ['{"limit":3}', "[]", "null", "42", '"tekst"']) {
      expect(parseWidgetFile([{ ...VALID_WIDGET, config }]).problems).toEqual([]);
    }
    for (const config of ["{limit:3}", "", "  ", 7]) {
      const result = parseWidgetFile([{ ...VALID_WIDGET, config }]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/dashboard.ndjson", line: 1,
        detail: "config",
      });
      expect(result.data).toBeNull();
    }
  });

  // Which widgets EXIST is the module registry's catalogue, not the parser's:
  // a layout keeps a placement whose module this build does not carry, so a
  // well-formed id nobody publishes must restore untouched.
  it("accepts a well-formed widget id no module publishes, and refuses a malformed one", () => {
    expect(parseWidgetFile([{ ...VALID_WIDGET, widgetId: "finance:budzet" }]).problems).toEqual([]);
    for (const widgetId of ["danas", "calendar:danas:extra", "Calendar:Danas", "calendar: danas", ":danas"]) {
      const result = parseWidgetFile([{ ...VALID_WIDGET, widgetId }]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/dashboard.ndjson", line: 1,
        detail: "widgetId",
      });
      expect(result.data).toBeNull();
    }
  });

  const BAD_WIDGET_ROWS: { name: string; row: Record<string, unknown>; detail: string }[] = [
    { name: "no instance id", row: { instanceId: undefined }, detail: "instanceId" },
    { name: "an empty instance id", row: { instanceId: "" }, detail: "instanceId" },
    { name: "no profile", row: { profileId: undefined }, detail: "profileId" },
    { name: "no widget id", row: { widgetId: undefined }, detail: "widgetId" },
    { name: "no rank at all", row: { rank: undefined }, detail: "rank" },
    { name: "no created_at", row: { createdAt: undefined }, detail: "createdAt" },
    { name: "a malformed updated_at", row: { updatedAt: "juče" }, detail: "updatedAt" },
  ];

  for (const { name, row, detail } of BAD_WIDGET_ROWS) {
    it(`refuses a widget row with ${name}`, () => {
      const result = parseWidgetFile([{ ...VALID_WIDGET, ...row }]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/dashboard.ndjson", line: 1, detail,
      });
      expect(result.data).toBeNull();
    });
  }

  // A PLACEMENT's identity is its own instance id (migration 032's PRIMARY
  // KEY) — the same widget twice is a layout, two rows sharing an id is not.
  it("accepts the same widget placed twice and refuses two rows sharing an instance id", () => {
    expect(
      parseWidgetFile([VALID_WIDGET, { ...VALID_WIDGET, instanceId: "dw2", rank: "i1" }])
        .problems,
    ).toEqual([]);

    const result = parseWidgetFile([VALID_WIDGET, { ...VALID_WIDGET, size: "L" }]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "duplicate-id", path: "data/dashboard.ndjson", line: 2,
      detail: "dw1",
    });
    expect(result.data).toBeNull();
  });

  it("refuses a widget record filed in another data file", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/notes.ndjson": ndjson([VALID_WIDGET]) } })),
    );
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/notes.ndjson", line: 1, detail: "type",
    });
    expect(result.data).toBeNull();
  });
});

describe("parseImportArchive — dashboard sets (migration 043 / ADR-055)", () => {
  const T = "2026-07-31T09:00:00.000Z";

  const VALID_SET = {
    type: "dashboard-set", id: "set1", profileId: "profile1", name: "Fakultet",
    rank: FIRST_RANK, createdAt: T, updatedAt: T,
  };
  const WIDGET_IN_SET = {
    type: "dashboard-widget", instanceId: "dw1", profileId: "profile1",
    widgetId: "calendar:danas", size: "M", rank: FIRST_RANK, config: null,
    createdAt: T, updatedAt: T, setId: "set1",
  };

  function parseDashboardFile(rows: readonly Record<string, unknown>[], mode?: "import") {
    return parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/dashboard.ndjson": ndjson(rows) } }), {
        ...(mode === undefined ? {} : { mode }),
      }),
    );
  }

  it("round-trips a named set and the widget filed into it", () => {
    const result = parseDashboardFile([VALID_SET, WIDGET_IN_SET]);
    expect(result.problems).toEqual([]);
    expect(result.data?.dashboardSets).toEqual([
      {
        id: "set1", profileId: "profile1", name: "Fakultet", rank: FIRST_RANK,
        createdAt: T, updatedAt: T,
      },
    ]);
    expect(result.data?.dashboardWidgets).toEqual([
      {
        instanceId: "dw1", profileId: "profile1", widgetId: "calendar:danas", size: "M",
        rank: FIRST_RANK, config: null, createdAt: T, updatedAt: T, setId: "set1",
      },
    ]);
  });

  // Optional with a default (the ADR-028 rule, `kind`'s precedent): an absent
  // `setId` means the DEFAULT board, which is what every widget in every
  // pre-1.21.0 archive actually was — so no `ArchiveEra` flag is involved, and
  // an explicit null says the same thing a missing key does.
  it("defaults an absent setId to null — the default board — and accepts an explicit null", () => {
    const bare = { ...WIDGET_IN_SET };
    delete (bare as Record<string, unknown>).setId;
    for (const row of [bare, { ...WIDGET_IN_SET, setId: null }]) {
      const result = parseDashboardFile([row]);
      expect(result.problems).toEqual([]);
      expect(result.data?.dashboardWidgets[0]?.setId).toBeNull();
    }
  });

  it("refuses a setId that is present but not a non-empty string", () => {
    for (const setId of ["", 7, {}]) {
      const result = parseDashboardFile([VALID_SET, { ...WIDGET_IN_SET, setId }]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/dashboard.ndjson", line: 2,
        detail: "setId",
      });
      expect(result.data).toBeNull();
    }
  });

  it("a restore puts a widget whose board the archive lacks on the default board", () => {
    const result = parseDashboardFile([{ ...WIDGET_IN_SET, setId: "missing" }]);
    expect(result.problems).toContainEqual({
      severity: "warning", code: "unknown-reference", path: "data/dashboard.ndjson", line: 1,
      detail: "setId=missing",
    });
    expect(settledOf(result)).toEqual([["dashboard-widget", "kept", null]]);
    expect(result.data?.dashboardWidgets[0]?.setId).toBeNull();
  });

  it("import mode detaches such a widget onto the default board instead", () => {
    const result = parseDashboardFile([{ ...WIDGET_IN_SET, setId: "missing" }], "import");
    expect(result.problems).toContainEqual({
      severity: "warning", code: "unknown-reference", path: "data/dashboard.ndjson", line: 1,
      detail: "setId=missing",
    });
    expect(result.data?.dashboardWidgets[0]?.setId).toBeNull();
  });

  it("defaults an absent activeSetId to null and round-trips a present one", () => {
    const settings = {
      type: "dashboard-settings", profileId: "profile1", backgroundHash: null,
      backgroundMime: null, backgroundSizeBytes: null, backgroundDim: 40,
    };
    const bare = parseDashboardFile([settings]);
    expect(bare.problems).toEqual([]);
    expect(bare.data?.dashboardSettings[0]?.activeSetId).toBeNull();

    const chosen = parseDashboardFile([VALID_SET, { ...settings, activeSetId: "set1" }]);
    expect(chosen.problems).toEqual([]);
    expect(chosen.data?.dashboardSettings[0]?.activeSetId).toBe("set1");
  });

  it("an activeSetId that names no set in the archive falls back to the default board, in both modes", () => {
    const settings = {
      type: "dashboard-settings", profileId: "profile1", backgroundHash: null,
      backgroundMime: null, backgroundSizeBytes: null, backgroundDim: 40,
      activeSetId: "missing",
    };
    const restored = parseDashboardFile([settings]);
    expect(restored.problems).toContainEqual({
      severity: "warning", code: "unknown-reference", path: "data/dashboard.ndjson", line: 1,
      detail: "activeSetId=missing",
    });
    expect(restored.data?.dashboardSettings[0]?.activeSetId).toBeNull();

    const salvaged = parseDashboardFile([settings], "import");
    expect(salvaged.data?.dashboardSettings[0]?.activeSetId).toBeNull();
  });

  const BAD_SET_ROWS: { name: string; row: Record<string, unknown>; detail: string }[] = [
    { name: "no id", row: { id: undefined }, detail: "id" },
    { name: "an empty id", row: { id: "" }, detail: "id" },
    { name: "no profile", row: { profileId: undefined }, detail: "profileId" },
    { name: "no name", row: { name: undefined }, detail: "name" },
    { name: "a whitespace-only name", row: { name: "   " }, detail: "name" },
    { name: "an over-100-character name", row: { name: "x".repeat(101) }, detail: "name" },
    { name: "a rank that is not a string", row: { rank: 1024 }, detail: "rank" },
    { name: "no created_at", row: { createdAt: undefined }, detail: "createdAt" },
    { name: "a malformed updated_at", row: { updatedAt: "juče" }, detail: "updatedAt" },
  ];

  for (const { name, row, detail } of BAD_SET_ROWS) {
    it(`refuses a set row with ${name}`, () => {
      const result = parseDashboardFile([{ ...VALID_SET, ...row }]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/dashboard.ndjson", line: 1, detail,
      });
      expect(result.data).toBeNull();
    });
  }

  it("refuses two rows sharing a set id", () => {
    const result = parseDashboardFile([VALID_SET, { ...VALID_SET, name: "Posao" }]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "duplicate-id", path: "data/dashboard.ndjson", line: 2,
      detail: "set1",
    });
    expect(result.data).toBeNull();
  });

  it("refuses a set record filed in another data file", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/notes.ndjson": ndjson([VALID_SET]) } })),
    );
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/notes.ndjson", line: 1, detail: "type",
    });
    expect(result.data).toBeNull();
  });
});

describe("parseImportArchive — recurrence (ADR-024)", () => {
  /** The `invalid-record` details a one-row file produced, in discovery order. */
  function detailsFor(path: string, row: Record<string, unknown>): (string | undefined)[] {
    const result = parseImportArchive(emptyInputWith(baseFiles({ fileContents: { [path]: ndjson([row]) } })));
    expect(result.data).toBeNull();
    return result.problems.filter((problem) => problem.code === "invalid-record").map((p) => p.detail);
  }

  it("accepts a task whose rule sits beside the due date it phases from, and canonicalizes it", () => {
    const task = {
      ...VALID_TASK,
      dueDate: "2026-08-01",
      // Weekday list out of order: the reader returns the engine's canonical form.
      recurrence: { freq: { kind: "weekly", interval: 2, days: [4, 1] }, end: { kind: "never" } },
    };
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/tasks.ndjson": tasksFile([task]) } })),
    );
    expect(result.problems).toEqual([]);
    expect(result.data?.tasks[0]?.recurrence).toEqual({
      freq: { kind: "weekly", interval: 2, days: [1, 4] },
      end: { kind: "never" },
    });
  });

  const BAD_TASKS: { name: string; row: Record<string, unknown>; detail: string }[] = [
    { name: "the field is absent entirely", row: { recurrence: undefined }, detail: "recurrence" },
    { name: "the rule is not an object", row: { recurrence: "daily" }, detail: "recurrence" },
    {
      name: "an interval outside the engine's bounds",
      row: { dueDate: "2026-08-01", recurrence: { freq: { kind: "daily", interval: 0 }, end: { kind: "never" } } },
      detail: "recurrence",
    },
    {
      name: "an unknown frequency kind",
      row: { dueDate: "2026-08-01", recurrence: { freq: { kind: "hourly", interval: 1 }, end: { kind: "never" } } },
      detail: "recurrence",
    },
    {
      name: "an until date that is not a real calendar day",
      row: {
        dueDate: "2026-08-01",
        recurrence: { freq: { kind: "daily", interval: 1 }, end: { kind: "until", date: "2026-02-30" } },
      },
      detail: "recurrence",
    },
    {
      name: "a rule with no due date to advance",
      row: { dueDate: null, recurrence: { freq: { kind: "daily", interval: 1 }, end: { kind: "never" } } },
      detail: "recurrence",
    },
    // ADR-028: the ladder's rules are `TaskStore`'s, re-checked here because
    // an archive is the one way a value reaches the column without the store.
    { name: "no reminder ladder at all", row: { reminderOffsets: undefined }, detail: "reminderOffsets" },
    { name: "a reminder ladder that is not an array", row: { reminderOffsets: 3 }, detail: "reminderOffsets" },
    { name: "a negative lead time", row: { dueDate: "2026-08-01", reminderOffsets: [-1] }, detail: "reminderOffsets[0]" },
    { name: "a fractional lead time", row: { dueDate: "2026-08-01", reminderOffsets: [3, 1.5] }, detail: "reminderOffsets[1]" },
    {
      name: "a lead time beyond the one-year cap",
      row: { dueDate: "2026-08-01", reminderOffsets: [366] },
      detail: "reminderOffsets[0]",
    },
    { name: "the same lead time twice", row: { dueDate: "2026-08-01", reminderOffsets: [3, 3] }, detail: "reminderOffsets" },
    {
      name: "more lead times than a task may carry",
      row: { dueDate: "2026-08-01", reminderOffsets: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
      detail: "reminderOffsets",
    },
    // The cross-field half: a ladder with nothing to count back from.
    { name: "a ladder with no due date to count back from", row: { dueDate: null, reminderOffsets: [3] }, detail: "dueDate" },
  ];

  for (const { name, row, detail } of BAD_TASKS) {
    it(`refuses a task with ${name}`, () => {
      expect(detailsFor("data/tasks.ndjson", { ...VALID_TASK, ...row })).toContain(detail);
    });
  }

  it("accepts a task whose reminder ladder sits beside the due date it counts back from, in any order", () => {
    const task = { ...VALID_TASK, dueDate: "2026-08-10", reminderOffsets: [7, 0] };
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/tasks.ndjson": tasksFile([task]) } })),
    );
    expect(result.problems).toEqual([]);
    // Order carries no meaning on the way in — `RestoreStore` writes it sorted.
    expect(result.data?.tasks[0]?.reminderOffsets).toEqual([7, 0]);
  });

  it("accepts an event master with a rule, its exceptions and a reminder ladder in any order", () => {
    const event = {
      ...VALID_EVENT,
      recurrence: WEEKLY_RULE,
      recurrenceExdates: ["2026-07-17"],
      reminderOffsets: [1440, 15],
    };
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/calendar.ndjson": ndjson([event]) } })),
    );
    expect(result.problems).toEqual([]);
    expect(result.data?.events[0]?.recurrence).toEqual(WEEKLY_RULE);
    expect(result.data?.events[0]?.recurrenceExdates).toEqual(["2026-07-17"]);
    // Order carries no meaning on the way in — `RestoreStore` writes it sorted.
    expect(result.data?.events[0]?.reminderOffsets).toEqual([1440, 15]);
  });

  const BAD_EVENTS: { name: string; row: Record<string, unknown>; detail: string }[] = [
    { name: "no exdate list at all", row: { recurrenceExdates: undefined }, detail: "recurrenceExdates" },
    { name: "an exdate list that is not an array", row: { recurrenceExdates: "2026-07-17" }, detail: "recurrenceExdates" },
    {
      name: "an exdate that is not a real calendar day",
      row: { recurrence: WEEKLY_RULE, recurrenceExdates: ["2026-02-30"] },
      detail: "recurrenceExdates[0]",
    },
    {
      name: "an exdate that is an instant rather than a date",
      row: { recurrence: WEEKLY_RULE, recurrenceExdates: ["2026-07-17T00:00:00.000Z"] },
      detail: "recurrenceExdates[0]",
    },
    {
      name: "exceptions but no series to except them from",
      row: { recurrence: null, recurrenceExdates: ["2026-07-17"] },
      detail: "recurrenceExdates",
    },
    {
      name: "a rule on a start whose own day does not exist",
      row: { startAt: "2026-02-30T09:00:00.000Z", recurrence: WEEKLY_RULE },
      detail: "startAt",
    },
    // CAL-006: the ladder's rules are `EventStore`'s, re-checked here because
    // an archive is the one way a value reaches the column without the store.
    { name: "no reminder ladder at all", row: { reminderOffsets: undefined }, detail: "reminderOffsets" },
    { name: "a reminder ladder that is not an array", row: { reminderOffsets: 15 }, detail: "reminderOffsets" },
    { name: "a negative lead time", row: { reminderOffsets: [-1] }, detail: "reminderOffsets[0]" },
    { name: "a fractional lead time", row: { reminderOffsets: [15, 1.5] }, detail: "reminderOffsets[1]" },
    { name: "a lead time beyond the 30-day cap", row: { reminderOffsets: [43_201] }, detail: "reminderOffsets[0]" },
    { name: "the same lead time twice", row: { reminderOffsets: [15, 15] }, detail: "reminderOffsets" },
    {
      name: "more lead times than an event may carry",
      row: { reminderOffsets: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
      detail: "reminderOffsets",
    },
  ];

  for (const { name, row, detail } of BAD_EVENTS) {
    it(`refuses an event with ${name}`, () => {
      expect(detailsFor("data/calendar.ndjson", { ...VALID_EVENT, ...row })).toContain(detail);
    });
  }

  it("accepts a person with a known year and one with neither year nor note", () => {
    const withoutYear = { ...VALID_PERSON, id: "pe2", kind: "anniversary", year: null, note: null };
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/calendar.ndjson": ndjson([VALID_PERSON, withoutYear]) } })),
    );
    expect(result.problems).toEqual([]);
    expect(result.data?.people).toEqual([
      {
        id: "pe1", profileId: "profile1", name: "Marko", kind: "birthday", month: 3, day: 14,
        year: 1990, note: "Voli čaj", createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z",
      },
      {
        id: "pe2", profileId: "profile1", name: "Marko", kind: "anniversary", month: 3, day: 14,
        year: null, note: null, createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ]);
  });

  it("accepts a leap-day person — 29 February is a real birthday", () => {
    const result = parseImportArchive(
      emptyInputWith(
        baseFiles({
          fileContents: { "data/calendar.ndjson": ndjson([{ ...VALID_PERSON, month: 2, day: 29 }]) },
        }),
      ),
    );
    expect(result.problems).toEqual([]);
    expect(result.data?.people[0]?.day).toBe(29);
  });

  const BAD_PEOPLE: { name: string; row: Record<string, unknown>; detail: string }[] = [
    { name: "an empty name", row: { name: "" }, detail: "name" },
    { name: "an unknown kind", row: { kind: "imendan" }, detail: "kind" },
    { name: "month 0", row: { month: 0 }, detail: "month" },
    { name: "month 13", row: { month: 13 }, detail: "month" },
    { name: "day 0", row: { day: 0 }, detail: "day" },
    { name: "day 32", row: { day: 32 }, detail: "day" },
    { name: "a fractional month", row: { month: 3.5 }, detail: "month" },
    // The pair no SQL CHECK can see (migration 020): each column is in range
    // and the day still does not exist in any year.
    { name: "30 February", row: { month: 2, day: 30 }, detail: "day" },
    { name: "31 April", row: { month: 4, day: 31 }, detail: "day" },
    { name: "a year before 1900", row: { year: 1899 }, detail: "year" },
    { name: "a typo'd year", row: { year: 19_858 }, detail: "year" },
    { name: "a fractional year", row: { year: 1990.5 }, detail: "year" },
    { name: "a missing timestamp", row: { updatedAt: undefined }, detail: "updatedAt" },
  ];

  for (const { name, row, detail } of BAD_PEOPLE) {
    it(`refuses a person with ${name}`, () => {
      expect(detailsFor("data/calendar.ndjson", { ...VALID_PERSON, ...row })).toContain(detail);
    });
  }

  it("refuses a person record filed in the wrong data file", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/tasks.ndjson": ndjson([VALID_PERSON]) } })),
    );
    expect(result.problems).toContainEqual({
      severity: "error",
      code: "invalid-record",
      path: "data/tasks.ndjson",
      line: 1,
      detail: "type",
    });
    expect(result.data).toBeNull();
  });
});

/**
 * A backup's whole point is that it restores. Nine REQUIRED fields have been
 * added to existing record types since the first release — task/event
 * `recurrence`, event `recurrenceExdates`, event `reminderOffsets` (all three
 * inside `1.0.x`, with no bump), task `reminderOffsets` (at the `1.2.0` bump),
 * a task's `listId`/`sectionId`/`position` (at the `1.3.0` one) and a note
 * folder's `defaultTemplateId`/`isCaptureDefault` (at `1.7.0`, covered in its
 * own suite below) — and without the era gate every archive written before each
 * of them would be refused outright for a field that did not exist yet.
 */
describe("parseImportArchive — older eras (fields added after the first release)", () => {
  /** `VALID_TASK` as a 1.0.0 writer emitted it: derived by REMOVING the fields added since, so this fixture cannot drift from the current row shape. */
  function eraTask(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    const {
      recurrence: _recurrence,
      reminderOffsets: _reminderOffsets,
      listId: _listId,
      sectionId: _sectionId,
      rank: _rank,
      ...rest
    } = VALID_TASK;
    return { ...rest, ...overrides };
  }

  /** `VALID_EVENT` as a 1.0.0 writer emitted it — same derivation, three fields. */
  function eraEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    const {
      recurrence: _recurrence,
      recurrenceExdates: _recurrenceExdates,
      reminderOffsets: _reminderOffsets,
      ...rest
    } = VALID_EVENT;
    return { ...rest, ...overrides };
  }

  /** Parses `tasks`/`events` under a manifest declaring `schemaVersion` — the one variable every case below turns. */
  function parseAt(
    schemaVersion: string,
    tasks: readonly Record<string, unknown>[],
    events: readonly Record<string, unknown>[] = [],
  ) {
    return parseImportArchive(
      emptyInputWith(
        baseFiles({
          schemaVersion,
          fileContents: {
            "data/tasks.ndjson": ndjson(tasks),
            "data/calendar.ndjson": ndjson(events),
          },
        }),
      ),
    );
  }

  const invalidDetails = (result: ReturnType<typeof parseAt>): (string | undefined)[] =>
    result.problems.filter((problem) => problem.code === "invalid-record").map((p) => p.detail);

  it("parses a 1.0.0 archive whose rows predate all seven fields, defaulting each", () => {
    const result = parseAt("1.0.0", [eraTask()], [eraEvent()]);

    expect(result.problems).toEqual([]);
    expect(result.data?.tasks[0]).toMatchObject({
      recurrence: null,
      reminderOffsets: [],
      // TASK-004: no list to point at, which is exactly what `RestoreStore`
      // reads as "put this task in the target profile's Inbox". And with no
      // scope to be ordered within, `orderRank` never runs at all — the row
      // gets `FIRST_RANK` rather than a value it computes (`writesOrderRanks`).
      listId: null,
      sectionId: null,
      rank: FIRST_RANK,
    });
    expect(result.data?.events[0]).toMatchObject({
      recurrence: null,
      recurrenceExdates: [],
      reminderOffsets: [],
    });
  });

  it("refuses those very same rows under a 1.2.0 manifest, naming the missing field", () => {
    const result = parseAt("1.2.0", [eraTask()], [eraEvent()]);

    // Each parser reports its FIRST missing field, in the row's own field order.
    expect(invalidDetails(result)).toEqual(["recurrence", "recurrence"]);
    expect(result.data).toBeNull();
  });

  it("refuses each field individually at the era that writes it", () => {
    const { reminderOffsets: _ladder, ...taskWithoutLadder } = VALID_TASK;
    const { recurrenceExdates: _exdates, ...eventWithoutExdates } = VALID_EVENT;
    const { reminderOffsets: _eventLadder, ...eventWithoutLadder } = VALID_EVENT;

    expect(invalidDetails(parseAt("1.2.0", [taskWithoutLadder]))).toEqual(["reminderOffsets"]);
    expect(invalidDetails(parseAt("1.2.0", [], [eventWithoutExdates]))).toEqual(["recurrenceExdates"]);
    expect(invalidDetails(parseAt("1.2.0", [], [eventWithoutLadder]))).toEqual(["reminderOffsets"]);
  });

  it("lets a 1.1.0 archive omit only what the 1.2.0 bump added", () => {
    const { reminderOffsets: _ladder, ...taskWithoutLadder } = VALID_TASK;
    // The list travels with it: `listId` is PRESENT on this row, and leniency
    // never weakens a present value — its reference check included. Below
    // `1.39.0` the ordering key both rows carry is `position`, not `rank` —
    // carrying `rank` here too is harmless (`orderRank` ignores it below
    // `writesOrderRanks`), but a value it DOES read must be present.
    const accepted = parseAt("1.1.0", [
      { ...VALID_TASK_LIST, position: 1024 },
      { ...taskWithoutLadder, position: 1024 },
    ]);
    expect(accepted.problems).toEqual([]);
    expect(accepted.data?.tasks[0]?.reminderOffsets).toEqual([]);

    // The three that shipped inside 1.0.x were always written by a 1.1 writer,
    // so their absence there is a damaged row, not an older archive.
    const { recurrence: _rule, ...eventWithoutRule } = VALID_EVENT;
    const refused = parseAt("1.1.0", [], [eventWithoutRule]);
    expect(refused.problems).toContainEqual({
      severity: "error",
      code: "invalid-record",
      path: "data/calendar.ndjson",
      line: 1,
      detail: "recurrence",
    });
    expect(refused.data).toBeNull();
  });

  it("applies the cross-field rules to the defaulted values", () => {
    // A 1.0.x master with a rule but no exdates key: the exceptions default to
    // `[]`, which satisfies the "exceptions belong to a series" pair rule —
    // defaulting can only ever produce the empty, always-valid side of it.
    const accepted = parseAt("1.0.0", [], [eraEvent({ recurrence: WEEKLY_RULE })]);
    expect(accepted.problems).toEqual([]);
    expect(accepted.data?.events[0]).toMatchObject({
      recurrence: WEEKLY_RULE,
      recurrenceExdates: [],
      reminderOffsets: [],
    });

    // And a lenient era does not weaken a cross-field rule for a field that IS
    // present: a rule still needs a due date, a ladder still needs one to count
    // back from.
    const dailyRule = { freq: { kind: "daily", interval: 1 }, end: { kind: "never" } };
    expect(invalidDetails(parseAt("1.0.0", [eraTask({ recurrence: dailyRule })]))).toEqual([
      "recurrence",
    ]);
    expect(invalidDetails(parseAt("1.0.0", [eraTask({ reminderOffsets: [3] })]))).toEqual(["dueDate"]);
  });

  it("validates a PRESENT value strictly in every era — leniency covers absence only", () => {
    // Based on the FULL rows, so each case turns exactly one field and the
    // assertion cannot be satisfied by some earlier field being absent.
    for (const schemaVersion of ["1.0.0", "1.1.0", "1.2.0"]) {
      const task = (overrides: Record<string, unknown>) => ({ ...VALID_TASK, ...overrides });
      const event = (overrides: Record<string, unknown>) => ({ ...VALID_EVENT, ...overrides });

      // Malformed.
      expect(invalidDetails(parseAt(schemaVersion, [task({ recurrence: "daily" })]))).toEqual([
        "recurrence",
      ]);
      expect(
        invalidDetails(parseAt(schemaVersion, [task({ dueDate: "2026-08-01", reminderOffsets: [-1] })])),
      ).toEqual(["reminderOffsets[0]"]);
      expect(invalidDetails(parseAt(schemaVersion, [], [event({ reminderOffsets: 15 })]))).toEqual([
        "reminderOffsets",
      ]);
      // An explicit `null` is PRESENT, not absent: a writer that emitted the key
      // meant it, and `null` is not a list.
      expect(
        invalidDetails(parseAt(schemaVersion, [], [event({ recurrenceExdates: null })])),
      ).toEqual(["recurrenceExdates"]);
      expect(invalidDetails(parseAt(schemaVersion, [task({ reminderOffsets: null })]))).toEqual([
        "reminderOffsets",
      ]);
    }
  });
});

/**
 * ADR-036's own era gate: a note folder's `defaultTemplateId` and
 * `isCaptureDefault` were added AT the `1.7.0` bump, so every archive written
 * before it carries neither — and a backup that cannot be restored is not a
 * backup. Structured exactly like the task/event suite above, because it is the
 * same rule: absence is defaulted below the bump, required at and above it, and
 * a PRESENT value is strict in every era.
 */
describe("parseImportArchive — note folder preferences (the 1.7.0 era gate)", () => {
  /** `VALID_NOTE_FOLDER` as a pre-1.7 writer emitted it: derived by REMOVING the two fields, so the fixture cannot drift from the current row shape. */
  function eraFolder(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    const {
      defaultTemplateId: _defaultTemplateId,
      isCaptureDefault: _isCaptureDefault,
      ...rest
    } = VALID_NOTE_FOLDER;
    return { ...rest, ...overrides };
  }

  function parseFolders(schemaVersion: string, folders: readonly Record<string, unknown>[]) {
    return parseImportArchive(
      emptyInputWith(
        baseFiles({
          schemaVersion,
          fileContents: { "data/notes.ndjson": ndjson(folders) },
        }),
      ),
    );
  }

  const invalidDetails = (result: ReturnType<typeof parseFolders>): (string | undefined)[] =>
    result.problems.filter((problem) => problem.code === "invalid-record").map((p) => p.detail);

  it("defaults both preferences on a 1.6.0 archive that predates them", () => {
    const result = parseFolders("1.6.0", [eraFolder()]);

    expect(result.problems).toEqual([]);
    expect(result.data?.noteFolders[0]).toMatchObject({
      defaultTemplateId: null,
      isCaptureDefault: false,
    });
  });

  it("refuses that same row at 1.7.0, naming the field the bump made required", () => {
    const result = parseFolders("1.7.0", [eraFolder()]);

    expect(invalidDetails(result)).toEqual(["defaultTemplateId"]);
    expect(result.data).toBeNull();
  });

  it("refuses a row missing only the capture flag at 1.7.0", () => {
    const { isCaptureDefault: _flag, ...withoutFlag } = VALID_NOTE_FOLDER;
    expect(invalidDetails(parseFolders("1.7.0", [withoutFlag]))).toEqual(["isCaptureDefault"]);
  });

  it("validates a PRESENT value strictly in every era — leniency covers absence only", () => {
    for (const schemaVersion of ["1.0.0", "1.6.0", "1.7.0"]) {
      const folder = (overrides: Record<string, unknown>) => ({ ...VALID_NOTE_FOLDER, ...overrides });

      expect(invalidDetails(parseFolders(schemaVersion, [folder({ isCaptureDefault: 1 })]))).toEqual([
        "isCaptureDefault",
      ]);
      expect(
        invalidDetails(parseFolders(schemaVersion, [folder({ defaultTemplateId: "" })])),
      ).toEqual(["defaultTemplateId"]);
      // An explicit `null` capture flag is PRESENT, not absent: a writer that
      // emitted the key meant it, and `null` is not a boolean.
      expect(
        invalidDetails(parseFolders(schemaVersion, [folder({ isCaptureDefault: null })])),
      ).toEqual(["isCaptureDefault"]);
    }
  });

  // ADR-036's dangling-id rule, stated as a test: the archive names a template
  // it does not carry, and that is FINE — the id may be a built-in constant
  // that lives in no table at all, and even a missing stored row only ever
  // means "this folder creates a blank note".
  it("accepts a defaultTemplateId the archive carries no template for", () => {
    const result = parseFolders("1.7.0", [
      { ...VALID_NOTE_FOLDER, defaultTemplateId: "builtin:sastanak" },
      { ...VALID_NOTE_FOLDER, id: "nf2", defaultTemplateId: "no-such-template-row" },
    ]);

    expect(result.problems).toEqual([]);
    expect(result.data?.noteFolders.map((folder) => folder.defaultTemplateId)).toEqual([
      "builtin:sastanak",
      "no-such-template-row",
    ]);
  });

  // The capture mark is a per-profile SINGLETON — an invariant no single row can
  // break, so no per-row parser can catch it. Migration 028's partial unique
  // index would abort the restore transaction; catching it here names the row.
  it("refuses a second folder claiming the capture mark, naming only the later one", () => {
    const result = parseFolders("1.7.0", [
      { ...VALID_NOTE_FOLDER, id: "nf1", isCaptureDefault: true },
      { ...VALID_NOTE_FOLDER, id: "nf2", isCaptureDefault: true },
      { ...VALID_NOTE_FOLDER, id: "nf3", isCaptureDefault: false },
    ]);

    expect(result.problems).toEqual([
      {
        severity: "error",
        code: "invalid-record",
        path: "data/notes.ndjson",
        line: 2,
        detail: "isCaptureDefault",
      },
    ]);
    expect(result.data).toBeNull();
  });

  it("accepts exactly one claimant beside any number of unmarked folders", () => {
    const result = parseFolders("1.7.0", [
      { ...VALID_NOTE_FOLDER, id: "nf1", isCaptureDefault: false },
      { ...VALID_NOTE_FOLDER, id: "nf2", isCaptureDefault: true },
      { ...VALID_NOTE_FOLDER, id: "nf3", isCaptureDefault: false },
    ]);

    expect(result.problems).toEqual([]);
    expect(result.data?.noteFolders.filter((folder) => folder.isCaptureDefault)).toHaveLength(1);
  });

  // --- NOTE-002's per-folder view (1.17.0) --------------------------------
  //
  // NOT an era gate, unlike the two preferences above: `defaultView` is
  // optional WITH a default, so absence means `"list"` at every version and
  // there is no flag on `ArchiveEra` to consult. Only a present value is
  // checked — the same shape a task list's `viewConfig` arrived in at 1.16.0.

  /** `VALID_NOTE_FOLDER` as a pre-1.17 writer emitted it: derived by REMOVING the field, so the fixture cannot drift from the current row shape. */
  const withoutView = (): Record<string, unknown> => {
    const { defaultView: _defaultView, ...rest } = VALID_NOTE_FOLDER;
    return rest;
  };

  it("defaults defaultView to list wherever it is absent, in every era", () => {
    for (const schemaVersion of ["1.0.0", "1.7.0", "1.16.0", INTERCHANGE_SCHEMA_VERSION]) {
      const result = parseFolders(schemaVersion, [withoutView()]);
      expect(result.problems, schemaVersion).toEqual([]);
      expect(result.data?.noteFolders[0]?.defaultView, schemaVersion).toBe("list");
    }
  });

  it("reads an explicit null as the same absence — one meaning, two spellings", () => {
    const result = parseFolders(INTERCHANGE_SCHEMA_VERSION, [
      { ...VALID_NOTE_FOLDER, defaultView: null },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.data?.noteFolders[0]?.defaultView).toBe("list");
  });

  it("carries both shapes through", () => {
    const result = parseFolders(INTERCHANGE_SCHEMA_VERSION, [
      { ...VALID_NOTE_FOLDER, id: "nf1", defaultView: "list" },
      { ...VALID_NOTE_FOLDER, id: "nf2", defaultView: "cards" },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.data?.noteFolders.map((folder) => folder.defaultView)).toEqual([
      "list",
      "cards",
    ]);
  });

  it("refuses a present value outside the closed set, in every era", () => {
    // "kanban" and "calendar" are a TASK list's shapes (migration 038), not a
    // folder's — the nearest plausible mistake, and refused like any other.
    for (const schemaVersion of ["1.0.0", "1.16.0", INTERCHANGE_SCHEMA_VERSION]) {
      for (const view of ["kanban", "calendar", "grid", "", "List", 1]) {
        expect(
          invalidDetails(parseFolders(schemaVersion, [{ ...VALID_NOTE_FOLDER, defaultView: view }])),
          `${schemaVersion}/${String(view)}`,
        ).toEqual(["defaultView"]);
      }
    }
  });
});

/**
 * NOTE-002's third axis (1.27.0, migration 049). A new RECORD TYPE plus one
 * OPTIONAL-with-a-default field on `note`, so — like the folder's `defaultView`
 * — there is no `ArchiveEra` flag: absence means uncategorized at every version,
 * because that is what every note in every earlier archive actually was, and a
 * PRESENT value is checked strictly in every era.
 */
describe("parseImportArchive — the finance ledger (FIN slice a / 1.28.0)", () => {
  const T = "2026-07-01T00:00:00.000Z";
  const VALID_FIN_ACCOUNT = {
    type: "fin-account", id: "fa1", profileId: "profile1", name: "Tekući", kind: "current",
    currency: "RSD", openingBalance: 100_00, archived: false, createdAt: T, updatedAt: T,
  };
  const SECOND_ACCOUNT = {
    ...VALID_FIN_ACCOUNT, id: "fa2", name: "Štednja", kind: "savings", openingBalance: 0,
  };
  const EUR_ACCOUNT = { ...VALID_FIN_ACCOUNT, id: "fa3", name: "Devizni", currency: "EUR" };
  const VALID_FIN_CATEGORY = {
    type: "fin-category", id: "fc1", profileId: "profile1", name: "Hrana", kind: "expense",
    createdAt: T, updatedAt: T,
  };
  const VALID_FIN_TRANSACTION = {
    type: "fin-transaction", id: "ftx1", profileId: "profile1", accountId: "fa1",
    counterAccountId: null, categoryId: null, date: "2026-07-02", amount: -1250,
    payee: "Maxi", note: null, createdAt: T, updatedAt: T,
  };
  const VALID_FIN_BUDGET = {
    type: "fin-budget", id: "fb1", profileId: "profile1", categoryId: "fc1", currency: "RSD",
    amount: 300_00, createdAt: T, updatedAt: T,
  };

  function parseFinanceFile(rows: readonly Record<string, unknown>[]) {
    return parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/finance.ndjson": ndjson(rows) } })),
    );
  }

  const invalidDetails = (result: ReturnType<typeof parseFinanceFile>): (string | undefined)[] =>
    result.problems.filter((problem) => problem.code === "invalid-record").map((p) => p.detail);

  it("carries the four types through field for field", () => {
    const result = parseFinanceFile([
      VALID_FIN_ACCOUNT,
      VALID_FIN_CATEGORY,
      { ...VALID_FIN_TRANSACTION, categoryId: "fc1" },
      VALID_FIN_BUDGET,
    ]);
    expect(result.problems).toEqual([]);
    expect(result.data?.finAccounts).toEqual([
      {
        id: "fa1", profileId: "profile1", name: "Tekući", kind: "current", currency: "RSD",
        openingBalance: 10000, archived: false, createdAt: T, updatedAt: T,
      },
    ]);
    expect(result.data?.finCategories).toEqual([
      { id: "fc1", profileId: "profile1", name: "Hrana", kind: "expense", createdAt: T, updatedAt: T },
    ]);
    expect(result.data?.finTransactions).toEqual([
      {
        id: "ftx1", profileId: "profile1", accountId: "fa1", counterAccountId: null,
        categoryId: "fc1", date: "2026-07-02", amount: -1250, payee: "Maxi", note: null,
        // A pre-1.29.0/1.30.0 row carries neither key at all and parses to
        // null on both — a typed transaction, which is what every one of them
        // was.
        importKey: null, recurringId: null,
        createdAt: T, updatedAt: T,
      },
    ]);
    expect(result.data?.finBudgets).toEqual([
      {
        id: "fb1", profileId: "profile1", categoryId: "fc1", currency: "RSD", amount: 30000,
        createdAt: T, updatedAt: T,
      },
    ]);
  });

  it("REFUSES a non-integer amount rather than rounding somebody's money", () => {
    // The contract, not a convention: an archive whose money is a float is not
    // one this writer produced, and rounding it silently is the one thing an
    // importer of a ledger must never do.
    expect(invalidDetails(parseFinanceFile([{ ...VALID_FIN_ACCOUNT, openingBalance: 12.5 }])))
      .toEqual(["openingBalance"]);
    expect(
      invalidDetails(parseFinanceFile([VALID_FIN_ACCOUNT, { ...VALID_FIN_TRANSACTION, amount: -12.5 }])),
    ).toEqual(["amount"]);
    expect(
      invalidDetails(parseFinanceFile([VALID_FIN_CATEGORY, { ...VALID_FIN_BUDGET, amount: 99.5 }])),
    ).toEqual(["amount"]);
  });

  it("refuses a zero transaction amount and a non-positive budget", () => {
    expect(
      invalidDetails(parseFinanceFile([VALID_FIN_ACCOUNT, { ...VALID_FIN_TRANSACTION, amount: 0 }])),
    ).toEqual(["amount"]);
    for (const amount of [0, -1]) {
      expect(
        invalidDetails(parseFinanceFile([VALID_FIN_CATEGORY, { ...VALID_FIN_BUDGET, amount }])),
        String(amount),
      ).toEqual(["amount"]);
    }
  });

  it("refuses a currency that is not a three-letter upper-case ISO-4217 code", () => {
    for (const currency of ["rsd", "EURO", "R1D", "", 1]) {
      expect(
        invalidDetails(parseFinanceFile([{ ...VALID_FIN_ACCOUNT, currency }])),
        String(currency),
      ).toEqual(["currency"]);
    }
  });

  it("refuses an unknown account kind and an unknown category kind", () => {
    expect(invalidDetails(parseFinanceFile([{ ...VALID_FIN_ACCOUNT, kind: "kripto" }]))).toEqual([
      "kind",
    ]);
    expect(invalidDetails(parseFinanceFile([{ ...VALID_FIN_CATEGORY, kind: "stednja" }]))).toEqual([
      "kind",
    ]);
  });

  it("refuses a date that is not a real bare calendar day", () => {
    for (const date of ["2026-02-30", "2026-7-2", "2026-07-02T09:00:00Z", ""]) {
      expect(
        invalidDetails(parseFinanceFile([VALID_FIN_ACCOUNT, { ...VALID_FIN_TRANSACTION, date }])),
        String(date),
      ).toEqual(["date"]);
    }
  });

  it("carries a transfer as one row, and refuses the two shapes a transfer may not have", () => {
    const good = parseFinanceFile([
      VALID_FIN_ACCOUNT,
      SECOND_ACCOUNT,
      { ...VALID_FIN_TRANSACTION, counterAccountId: "fa2" },
    ]);
    expect(good.problems).toEqual([]);
    expect(good.data?.finTransactions).toHaveLength(1);
    expect(good.data?.finTransactions[0]?.counterAccountId).toBe("fa2");

    // Both sides the same account.
    expect(
      invalidDetails(
        parseFinanceFile([VALID_FIN_ACCOUNT, { ...VALID_FIN_TRANSACTION, counterAccountId: "fa1" }]),
      ),
    ).toEqual(["counterAccountId"]);
    // A transfer carrying a category: neither income nor expense.
    expect(
      invalidDetails(
        parseFinanceFile([
          VALID_FIN_ACCOUNT,
          SECOND_ACCOUNT,
          VALID_FIN_CATEGORY,
          { ...VALID_FIN_TRANSACTION, counterAccountId: "fa2", categoryId: "fc1" },
        ]),
      ),
    ).toEqual(["categoryId"]);
  });

  it("a restore keeps both sides of a transfer whose accounts are in different currencies", () => {
    // The currency of an account with transfers can be changed, and the balance of
    // both accounts counts the transfer afterwards too. An import still refuses
    // such a row, because there is no rate anywhere in this app.
    const rows = [VALID_FIN_ACCOUNT, EUR_ACCOUNT, { ...VALID_FIN_TRANSACTION, counterAccountId: "fa3" }];
    const result = parseFinanceFile(rows);
    expect(result.problems).toEqual([]);
    expect(result.settled).toEqual([]);
    expect(result.data?.finTransactions[0]).toMatchObject({ accountId: "fa1", counterAccountId: "fa3" });
    expect(settleProfileReferences(result.data ?? richProfileData())).toBe(result.data);

    const files = baseFiles({ fileContents: { "data/finance.ndjson": ndjson(rows) } });
    expect(parseImportArchive({ ...emptyInputWith(files), mode: "import" }).data?.finTransactions).toEqual([]);
  });

  it("a restore leaves out a transaction without its account and a budget without its category, with their lines", () => {
    const result = parseFinanceFile([
      { ...VALID_FIN_TRANSACTION, accountId: "nema" },
      { ...VALID_FIN_BUDGET, categoryId: "nema" },
    ]);
    expect(result.problems).toEqual([
      {
        severity: "warning", code: "unknown-reference", path: "data/finance.ndjson", line: 1,
        detail: "accountId=nema",
      },
      {
        severity: "warning", code: "unknown-reference", path: "data/finance.ndjson", line: 2,
        detail: "categoryId=nema",
      },
    ]);
    expect(settledOf(result)).toEqual([["fin-transaction", "left out", "Maxi"], ["fin-budget", "left out", null]]);
  });

  it("in salvage mode drops a transaction whose account is gone but only DETACHES its category", () => {
    const result = parseImportArchive(
      emptyInputWith(
        baseFiles({
          fileContents: {
            "data/finance.ndjson": ndjson([
              VALID_FIN_ACCOUNT,
              { ...VALID_FIN_TRANSACTION, categoryId: "nema" },
              { ...VALID_FIN_TRANSACTION, id: "ftx2", accountId: "nema" },
            ]),
          },
        }),
        { mode: "import" },
      ),
    );
    // The label was lost; the money still moved.
    expect(result.data?.finTransactions.map((row) => [row.id, row.categoryId])).toEqual([
      ["ftx1", null],
    ]);
    // Both dangling references are named in the salvage report — the detached
    // one as much as the dropped one, exactly as a note's detached folder is:
    // the report says what was WRONG, and the data says what survived.
    expect(result.dropped.map((drop) => [drop.type, drop.reason])).toEqual([
      ["fin-transaction", "unknown-reference"],
      ["fin-transaction", "unknown-reference"],
    ]);
  });

  it("in salvage mode DROPS half a transfer rather than turning it into an expense", () => {
    const result = parseImportArchive(
      emptyInputWith(
        baseFiles({
          fileContents: {
            "data/finance.ndjson": ndjson([
              VALID_FIN_ACCOUNT,
              { ...VALID_FIN_TRANSACTION, counterAccountId: "nema" },
            ]),
          },
        }),
        { mode: "import" },
      ),
    );
    // Detaching would have left a -12,50 expense the user never made.
    expect(result.data?.finTransactions).toEqual([]);
    expect(result.dropped.map((drop) => [drop.type, drop.module])).toEqual([
      ["fin-transaction", "finance"],
    ]);
  });

  it("refuses a second row with the same id", () => {
    const result = parseFinanceFile([VALID_FIN_ACCOUNT, { ...VALID_FIN_ACCOUNT, name: "Drugi" }]);
    expect(result.problems).toEqual([
      { severity: "error", code: "duplicate-id", path: "data/finance.ndjson", line: 2, detail: "fa1" },
    ]);
  });

  it("refuses a finance row outside data/finance.ndjson", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/notes.ndjson": ndjson([VALID_FIN_ACCOUNT]) } })),
    );
    expect(result.problems).toEqual([
      { severity: "error", code: "invalid-record", path: "data/notes.ndjson", line: 1, detail: "type" },
    ]);
  });

  it("reads a pre-1.28.0 archive, which carries no ledger at all, as an empty one", () => {
    const files = baseFiles({ schemaVersion: "1.27.0" });
    const manifest = JSON.parse(files.get("manifest.json") ?? "{}") as {
      checksums: Record<string, string>;
    };
    // A 1.27 writer produced neither the file nor its checksum.
    delete manifest.checksums["data/finance.ndjson"];
    files.delete("data/finance.ndjson");
    files.set("manifest.json", JSON.stringify(manifest));

    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toEqual([]);
    expect(result.data).toMatchObject({
      finAccounts: [],
      finCategories: [],
      finRecurring: [],
      finTransactions: [],
      finBudgets: [],
    });
  });
});

describe("parseImportArchive — FIN subscriptions (FIN slice d / 1.30.0)", () => {
  const T = "2026-07-01T00:00:00.000Z";
  const MONTHLY = { freq: { kind: "monthly-date", interval: 1, day: 5 }, end: { kind: "never" } };
  const ACCOUNT = {
    type: "fin-account", id: "fa1", profileId: "profile1", name: "Tekući", kind: "current",
    currency: "RSD", openingBalance: 100_00, archived: false, createdAt: T, updatedAt: T,
  };
  const CATEGORY = {
    type: "fin-category", id: "fc1", profileId: "profile1", name: "Zabava", kind: "expense",
    createdAt: T, updatedAt: T,
  };
  const SUBSCRIPTION = {
    type: "fin-recurring", id: "fr1", profileId: "profile1", accountId: "fa1", categoryId: "fc1",
    name: "Netflix", amount: -11_90, payee: null, note: null, recurrence: MONTHLY,
    startDate: "2026-07-05", nextRun: "2026-08-05", reminderDays: 2, createdAt: T, updatedAt: T,
  };
  const CHARGE = {
    type: "fin-transaction", id: "ftx1", profileId: "profile1", accountId: "fa1",
    counterAccountId: null, categoryId: "fc1", date: "2026-07-05", amount: -11_90,
    importKey: null,
    payee: "Netflix", note: null, recurringId: "fr1", createdAt: T, updatedAt: T,
  };

  function parseFinanceFile(rows: readonly Record<string, unknown>[]) {
    return parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/finance.ndjson": ndjson(rows) } })),
    );
  }

  const invalidDetails = (result: ReturnType<typeof parseFinanceFile>): (string | undefined)[] =>
    result.problems.filter((problem) => problem.code === "invalid-record").map((p) => p.detail);

  it("carries a subscription and its generated charge through field for field", () => {
    const result = parseFinanceFile([ACCOUNT, CATEGORY, SUBSCRIPTION, CHARGE]);
    expect(result.problems).toEqual([]);
    expect(result.data?.finRecurring).toEqual([
      {
        id: "fr1", profileId: "profile1", accountId: "fa1", categoryId: "fc1", name: "Netflix",
        amount: -1190, payee: null, note: null, recurrence: MONTHLY,
        startDate: "2026-07-05", nextRun: "2026-08-05", reminderDays: 2, pausedAt: null,
        createdAt: T, updatedAt: T,
      },
    ]);
    expect(result.data?.finTransactions[0]?.recurringId).toBe("fr1");
  });

  /**
   * ADR-074 / `1.31.0`. The fixture above carries no `pausedAt` at all, which is
   * exactly the shape a pre-`1.31.0` archive has — and it reads back as `null`,
   * the correct statement about it rather than a guess: before the pause
   * existed, every subscription that existed was charging. That is why the field
   * needs no `ArchiveEra` flag.
   */
  it("carries the pause, reads an archive written before it as not-paused, and refuses a bad one", () => {
    const paused = parseFinanceFile([
      ACCOUNT,
      CATEGORY,
      { ...SUBSCRIPTION, pausedAt: "2026-08-01T09:00:00.000Z" },
    ]);
    expect(paused.problems).toEqual([]);
    expect(paused.data?.finRecurring[0]?.pausedAt).toBe("2026-08-01T09:00:00.000Z");

    // Explicit null and absent are the same subscription, which is what makes
    // the older archive readable without a flag.
    for (const row of [{ ...SUBSCRIPTION, pausedAt: null }, SUBSCRIPTION]) {
      const result = parseFinanceFile([ACCOUNT, CATEGORY, row]);
      expect(result.problems).toEqual([]);
      expect(result.data?.finRecurring[0]?.pausedAt).toBeNull();
    }

    // Present means validated, in every era: a pause is a timestamp, and a
    // string that is not one is corruption rather than input to be coerced.
    expect(
      invalidDetails(parseFinanceFile([ACCOUNT, { ...SUBSCRIPTION, pausedAt: "juče" }])),
    ).toEqual(["pausedAt"]);
  });

  it("runs the rule through ADR-024's own validator, canonical form and all", () => {
    const result = parseFinanceFile([
      ACCOUNT,
      CATEGORY,
      {
        ...SUBSCRIPTION,
        recurrence: { freq: { kind: "weekly", interval: 2, days: [3, 0] }, end: { kind: "never" } },
      },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.data?.finRecurring[0]?.recurrence).toEqual({
      freq: { kind: "weekly", interval: 2, days: [0, 3] },
      end: { kind: "never" },
    });
  });

  it("refuses a rule that is not a rule, and a missing one — a subscription IS its schedule", () => {
    expect(
      invalidDetails(parseFinanceFile([ACCOUNT, { ...SUBSCRIPTION, recurrence: { freq: "svaki dan" } }])),
    ).toEqual(["recurrence"]);
    expect(invalidDetails(parseFinanceFile([ACCOUNT, { ...SUBSCRIPTION, recurrence: null }]))).toEqual(
      ["recurrence"],
    );
  });

  it("refuses a float or zero amount, and a reminder lead outside migration 053's own range", () => {
    expect(invalidDetails(parseFinanceFile([ACCOUNT, { ...SUBSCRIPTION, amount: -11.9 }]))).toEqual([
      "amount",
    ]);
    expect(invalidDetails(parseFinanceFile([ACCOUNT, { ...SUBSCRIPTION, amount: 0 }]))).toEqual([
      "amount",
    ]);
    for (const reminderDays of [-1, 366, 1.5]) {
      expect(
        invalidDetails(parseFinanceFile([ACCOUNT, { ...SUBSCRIPTION, reminderDays }])),
        String(reminderDays),
      ).toEqual(["reminderDays"]);
    }
  });

  it("accepts a spent series (a null cursor) and a subscription that never reminds", () => {
    const result = parseFinanceFile([
      ACCOUNT,
      { ...SUBSCRIPTION, categoryId: null, nextRun: null, reminderDays: null },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.data?.finRecurring[0]).toMatchObject({ nextRun: null, reminderDays: null });
  });

  it("DROPS a subscription whose account is gone — a template with nothing to charge is not one", () => {
    const result = parseImportArchive(
      emptyInputWith(
        baseFiles({ fileContents: { "data/finance.ndjson": ndjson([CATEGORY, SUBSCRIPTION]) } }),
        { mode: "import" },
      ),
    );
    expect(result.data?.finRecurring).toEqual([]);
    expect(result.dropped.map((drop) => [drop.type, drop.module])).toEqual([
      ["fin-recurring", "finance"],
    ]);
  });

  it("DETACHES a subscription's lost category rather than losing the schedule", () => {
    const result = parseImportArchive(
      emptyInputWith(
        baseFiles({ fileContents: { "data/finance.ndjson": ndjson([ACCOUNT, SUBSCRIPTION]) } }),
        { mode: "import" },
      ),
    );
    expect(result.data?.finRecurring[0]).toMatchObject({ id: "fr1", categoryId: null });
  });

  it("DETACHES a charge whose subscription is gone — the money moved, whatever made it", () => {
    const result = parseImportArchive(
      emptyInputWith(
        baseFiles({
          fileContents: { "data/finance.ndjson": ndjson([ACCOUNT, CATEGORY, CHARGE]) },
        }),
        { mode: "import" },
      ),
    );
    // Dropping it would have made every balance and every total wrong in order
    // to preserve a link nothing computes from — so the ROW survives, and the
    // salvage is reported as the detach it is.
    expect(result.data?.finTransactions).toEqual([
      {
        id: "ftx1", profileId: "profile1", accountId: "fa1", counterAccountId: null,
        categoryId: "fc1", date: "2026-07-05", amount: -1190, payee: "Netflix", note: null,
        importKey: null,
        recurringId: null, createdAt: T, updatedAt: T,
      },
    ]);
    expect(result.dropped.map((drop) => [drop.type, drop.detail])).toEqual([
      ["fin-transaction", "recurringId=fr1"],
    ]);
  });

  it("takes a charge's link with the subscription its own dangling account dropped", () => {
    const result = parseImportArchive(
      emptyInputWith(
        baseFiles({
          // No account row at all: the subscription drops, and the charge — whose
          // own account reference also dangles — drops with it.
          fileContents: { "data/finance.ndjson": ndjson([CATEGORY, SUBSCRIPTION, CHARGE]) },
        }),
        { mode: "import" },
      ),
    );
    expect(result.data?.finRecurring).toEqual([]);
    expect(result.data?.finTransactions).toEqual([]);
  });
});

describe("parseImportArchive — HABIT (slice a / 1.32.0)", () => {
  const T = "2026-07-01T00:00:00.000Z";
  const HABIT = {
    type: "habit", id: "hb1", profileId: "profile1", name: "Teretana", color: "maslina",
    schedule: { kind: "days", weekdays: [1, 3, 5] }, target: null, unit: null,
    reminderTime: "07:30", archivedAt: null, createdAt: T, updatedAt: T,
  };
  const COUNTED = {
    type: "habit", id: "hb2", profileId: "profile1", name: "Voda", color: null,
    schedule: { kind: "quota", perWeek: 5 }, target: 8, unit: "čaša",
    reminderTime: null, archivedAt: null, createdAt: T, updatedAt: T,
  };
  const ENTRY = {
    type: "habit-entry", id: "he1", habitId: "hb1", date: "2026-07-01", value: 1,
    createdAt: T, updatedAt: T,
  };

  function parseHabitsFile(rows: readonly Record<string, unknown>[]) {
    return parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/habits.ndjson": ndjson(rows) } })),
    );
  }

  const invalidDetails = (result: ReturnType<typeof parseHabitsFile>): (string | undefined)[] =>
    result.problems.filter((problem) => problem.code === "invalid-record").map((p) => p.detail);

  it("carries a habit and its day through field for field", () => {
    const result = parseHabitsFile([HABIT, COUNTED, ENTRY]);
    expect(result.problems).toEqual([]);
    expect(result.data?.habits).toEqual([
      {
        id: "hb1", profileId: "profile1", name: "Teretana", color: "maslina",
        schedule: { kind: "days", weekdays: [1, 3, 5] }, target: null, unit: null,
        reminderTime: "07:30", archivedAt: null, createdAt: T, updatedAt: T,
      },
      {
        id: "hb2", profileId: "profile1", name: "Voda", color: null,
        schedule: { kind: "quota", perWeek: 5 }, target: 8, unit: "čaša",
        reminderTime: null, archivedAt: null, createdAt: T, updatedAt: T,
      },
    ]);
    expect(result.data?.habitEntries).toEqual([
      { id: "he1", habitId: "hb1", date: "2026-07-01", value: 1, createdAt: T, updatedAt: T },
    ]);
  });

  it("returns the schedule CANONICAL, so a restored row and a fresh one are the same bytes", () => {
    const result = parseHabitsFile([
      { ...HABIT, schedule: { kind: "days", weekdays: [5, 1, 1, 3] } },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.data?.habits[0]?.schedule).toEqual({ kind: "days", weekdays: [1, 3, 5] });
  });

  /**
   * The module's central decision, enforced at the archive boundary: HABIT has
   * its own two-kind schedule vocabulary and speaks no ADR-024. A rule that any
   * `task`, `event` or `fin-recurring` row in this very archive would carry
   * happily is `invalid-record` here, because a streak over „every 3rd Tuesday
   * until March" is not a concept anyone can defend.
   */
  it("refuses an ADR-024 recurrence rule in the schedule field", () => {
    for (const schedule of [
      { freq: { kind: "daily", interval: 1 }, end: { kind: "never" } },
      { freq: { kind: "weekly", interval: 1, days: [0, 2, 4] }, end: { kind: "count", total: 10 } },
    ]) {
      expect(invalidDetails(parseHabitsFile([{ ...HABIT, schedule }]))).toEqual(["schedule"]);
    }
  });

  it.each([
    ["an empty weekday list", { kind: "days", weekdays: [] }],
    ["weekday 0 — the recurrence engine's numbering, not this one", { kind: "days", weekdays: [0] }],
    ["weekday 8", { kind: "days", weekdays: [8] }],
    ["a quota of eight", { kind: "quota", perWeek: 8 }],
    ["a quota of zero", { kind: "quota", perWeek: 0 }],
    ["a schedule that is a string", "days"],
    ["a missing schedule", undefined],
  ])("refuses %s", (_label, schedule) => {
    expect(invalidDetails(parseHabitsFile([{ ...HABIT, schedule }]))).toEqual(["schedule"]);
  });

  it("refuses a malformed habit, naming the field", () => {
    expect(invalidDetails(parseHabitsFile([{ ...HABIT, name: "" }]))).toEqual(["name"]);
    expect(invalidDetails(parseHabitsFile([{ ...HABIT, color: "neon" }]))).toEqual(["color"]);
    expect(invalidDetails(parseHabitsFile([{ ...COUNTED, target: 8.5 }]))).toEqual(["target"]);
    expect(invalidDetails(parseHabitsFile([{ ...COUNTED, target: 0 }]))).toEqual(["target"]);
    expect(invalidDetails(parseHabitsFile([{ ...HABIT, reminderTime: "7am" }]))).toEqual([
      "reminderTime",
    ]);
    expect(invalidDetails(parseHabitsFile([{ ...HABIT, archivedAt: "juče" }]))).toEqual([
      "archivedAt",
    ]);
  });

  it("refuses a unit with no target to be the unit of — migration 055's own pair CHECK", () => {
    expect(invalidDetails(parseHabitsFile([{ ...HABIT, unit: "čaša" }]))).toEqual(["unit"]);
  });

  it("carries the archive of a habit its owner has finished with", () => {
    const result = parseHabitsFile([{ ...HABIT, archivedAt: "2026-07-06T00:00:00.000Z" }]);
    expect(result.problems).toEqual([]);
    expect(result.data?.habits[0]?.archivedAt).toBe("2026-07-06T00:00:00.000Z");
  });

  it.each([
    ["a zero value — an untouched day is the ABSENCE of a row", 0],
    ["a negative value", -1],
    ["a fractional value", 2.5],
  ])("refuses an entry with %s", (_label, value) => {
    expect(invalidDetails(parseHabitsFile([HABIT, { ...ENTRY, value }]))).toEqual(["value"]);
  });

  it("refuses an entry whose day is not a real calendar date", () => {
    expect(invalidDetails(parseHabitsFile([HABIT, { ...ENTRY, date: "2026-02-30" }]))).toEqual([
      "date",
    ]);
  });

  it("refuses either type in another module's file", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/notes.ndjson": ndjson([HABIT]) } })),
    );
    expect(result.problems).toEqual([
      { severity: "error", code: "invalid-record", path: "data/notes.ndjson", line: 1, detail: "type" },
    ]);
  });

  it("refuses a second row with the same id", () => {
    const result = parseHabitsFile([HABIT, { ...HABIT, name: "Drugo" }]);
    expect(result.problems).toEqual([
      { severity: "error", code: "duplicate-id", path: "data/habits.ndjson", line: 2, detail: "hb1" },
    ]);
  });

  it("a restore leaves out an entry whose habit the archive lacks", () => {
    const result = parseHabitsFile([{ ...ENTRY, habitId: "nema" }]);
    expect(result.problems).toEqual([
      {
        severity: "warning", code: "unknown-reference", path: "data/habits.ndjson", line: 1,
        detail: "habitId=nema",
      },
    ]);
    expect(settledOf(result)).toEqual([["habit-entry", "left out", "2026-07-01"]]);
  });

  it("DROPS such an entry in import mode — a tick has nothing to detach into", () => {
    const result = parseImportArchive(
      emptyInputWith(
        baseFiles({
          fileContents: { "data/habits.ndjson": ndjson([HABIT, ENTRY, { ...ENTRY, id: "he2", habitId: "nema" }]) },
        }),
        { mode: "import" },
      ),
    );
    expect(result.data?.habitEntries.map((entry) => entry.id)).toEqual(["he1"]);
    expect(result.dropped).toEqual([
      { module: "habits", type: "habit-entry", reason: "unknown-reference", detail: "habitId=nema" },
    ]);
  });

  it("reads a pre-1.32.0 archive, which carries no habits at all, as an empty one", () => {
    const files = baseFiles({ schemaVersion: "1.31.0" });
    const manifest = JSON.parse(files.get("manifest.json") ?? "{}") as {
      checksums: Record<string, string>;
    };
    // A 1.31 writer produced neither the file nor its checksum.
    delete manifest.checksums["data/habits.ndjson"];
    files.delete("data/habits.ndjson");
    files.set("manifest.json", JSON.stringify(manifest));

    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toEqual([]);
    expect(result.data).toMatchObject({ habits: [], habitEntries: [] });
  });
});

describe("parseImportArchive — CANV (slice a / 1.36.0)", () => {
  const T = "2026-07-01T00:00:00.000Z";
  const SCENE = {
    type: "excalidraw",
    version: 2,
    source: "nexus",
    elements: [{ id: "el-rect", type: "rectangle", x: 10, y: 20 }],
    appState: { gridSize: 20 },
    files: {},
  };
  const BOARD = {
    type: "canvas-board", id: "cb1", profileId: "profile1", name: "Šema baze",
    scene: SCENE, createdAt: T, updatedAt: T,
  };

  function parseCanvasFile(rows: readonly Record<string, unknown>[]) {
    return parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/canvas.ndjson": ndjson(rows) } })),
    );
  }

  const invalidDetails = (result: ReturnType<typeof parseCanvasFile>): (string | undefined)[] =>
    result.problems.filter((problem) => problem.code === "invalid-record").map((p) => p.detail);

  it("carries a board and its whole drawing through field for field", () => {
    const result = parseCanvasFile([BOARD]);
    expect(result.problems).toEqual([]);
    expect(result.data?.canvasBoards).toEqual([
      { id: "cb1", profileId: "profile1", name: "Šema baze", scene: SCENE, createdAt: T, updatedAt: T },
    ]);
  });

  /**
   * The elements are NOT validated, and that is the type's central decision
   * rather than an omission (see `parseCanvasBoard`): a schema of our own for a
   * seventy-field element union would fall behind the editor that defines it,
   * and the first field this reader refused would be a legitimate drawing an
   * archive could no longer restore.
   */
  it("passes an element shape it knows nothing about straight through", () => {
    const exotic = { ...SCENE, elements: [{ whatever: true, nested: { deep: [1, 2, 3] } }] };
    const result = parseCanvasFile([{ ...BOARD, scene: exotic }]);
    expect(result.problems).toEqual([]);
    expect(result.data?.canvasBoards[0]?.scene.elements).toEqual(exotic.elements);
  });

  it("keeps an embedded image inside the row rather than expecting a blob", () => {
    const withImage = {
      ...SCENE,
      files: { "file-1": { mimeType: "image/png", dataURL: "data:image/png;base64,AAAA" } },
    };
    const result = parseCanvasFile([{ ...BOARD, scene: withImage }]);
    expect(result.problems).toEqual([]);
    expect(result.data?.canvasBoards[0]?.scene.files).toEqual(withImage.files);
    // Nothing in `blobs/` was named, so nothing was expected there either.
    expect(result.problems.filter((problem) => problem.code === "missing-blob")).toEqual([]);
  });

  it.each([
    ["a missing envelope tag", { ...SCENE, type: undefined }],
    ["the wrong envelope tag", { ...SCENE, type: "excalidraw-library" }],
    ["elements that are not an array", { ...SCENE, elements: {} }],
    ["an appState that is not an object", { ...SCENE, appState: [] }],
    ["files that are not an object", { ...SCENE, files: "none" }],
    ["a fractional version", { ...SCENE, version: 2.5 }],
    ["JSON that is not a scene at all", { hello: "world" }],
  ])("refuses %s, naming the field", (_label, scene) => {
    const result = parseCanvasFile([{ ...BOARD, scene }]);
    expect(invalidDetails(result)).toEqual(["scene"]);
    expect(result.data).toBeNull();
  });

  it.each([
    ["an empty name", { name: "" }],
    ["an over-long name", { name: "T".repeat(61) }],
  ])("refuses %s", (_label, patch) => {
    expect(invalidDetails(parseCanvasFile([{ ...BOARD, ...patch }]))).toEqual(["name"]);
  });

  it("refuses a scene past the size ceiling before a store ever sees it", () => {
    // Big enough to pass the ceiling on the SERIALISED form, which is what the
    // column will hold and what the store would otherwise refuse mid-restore.
    // An EMBEDDED image: a file that is not one is dropped before the ceiling
    // is measured (`foreignCanvasFiles`), so it could not test the ceiling.
    const huge = {
      ...SCENE,
      files: { big: { dataURL: `data:image/png;base64,${"A".repeat(9 * 1024 * 1024)}` } },
    };
    expect(invalidDetails(parseCanvasFile([{ ...BOARD, scene: huge }]))).toEqual(["scene"]);
  });

  it("drops a board's image that is not embedded, keeps the board, and warns naming it", () => {
    // A board from somebody else's archive whose image names a place to fetch
    // it from (`//host/…` is another machine on a page served from `file:`).
    const foreign = {
      ...SCENE,
      files: {
        own: { mimeType: "image/png", dataURL: "data:image/png;base64,AAA" },
        far: { mimeType: "image/png", dataURL: "//host/share/x.png" },
      },
    };
    const result = parseCanvasFile([{ ...BOARD, scene: foreign }]);
    expect(result.problems).toEqual([
      { severity: "warning", code: "foreign-image", path: "data/canvas.ndjson", line: 1, detail: "cb1" },
    ]);
    expect(result.data?.canvasBoards[0]?.scene.files).toEqual({ own: foreign.files.own });
  });

  it("refuses a second board carrying the same id", () => {
    const result = parseCanvasFile([BOARD, { ...BOARD, name: "Druga" }]);
    expect(result.problems).toEqual([
      { severity: "error", code: "duplicate-id", path: "data/canvas.ndjson", line: 2, detail: "cb1" },
    ]);
  });

  it("refuses a board filed in somebody else's data file", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/notes.ndjson": ndjson([BOARD]) } })),
    );
    expect(invalidDetails(result)).toEqual(["type"]);
  });

  it("reads a pre-1.36.0 archive, which carries no boards at all, as an empty one", () => {
    const files = baseFiles({ schemaVersion: "1.35.0" });
    const manifest = JSON.parse(files.get("manifest.json") ?? "{}") as {
      checksums: Record<string, string>;
    };
    // A 1.35 writer produced neither the file nor its checksum.
    delete manifest.checksums["data/canvas.ndjson"];
    files.delete("data/canvas.ndjson");
    files.set("manifest.json", JSON.stringify(manifest));

    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toEqual([]);
    expect(result.data).toMatchObject({ canvasBoards: [] });
  });
});

describe("parseImportArchive — ELEC circuits (ADR-085 slice E1 / 1.40.0)", () => {
  const T = "2026-07-03T00:00:00.000Z";

  const VALID_CIRCUIT = {
    type: "circuit", id: "ci1", profileId: "profile1", name: "Trepćuća dioda", notes: "5 V",
    createdAt: T, updatedAt: T,
  };

  const VALID_PART = {
    type: "circuit-part", id: "cp1", circuitId: "ci1", componentId: "arduino-uno", label: "",
    x: 0, y: 0, rotation: 0, createdAt: T, updatedAt: T,
  };

  const VALID_RESISTOR = {
    type: "circuit-part", id: "cp2", circuitId: "ci1", componentId: "resistor", label: "R1",
    x: 180.5, y: -40, rotation: 90, value: 220, createdAt: T, updatedAt: T,
  };

  const VALID_CHASSIS = {
    type: "circuit-chassis", circuitId: "ci1", shape: "diff-rover",
    bodyLength: 20, bodyWidth: 14, bodyHeight: 6,
    wheelRadius: 3.2, wheelWidth: 2.5, wheelTrack: 16, wheelBase: 12,
    bodyMass: 900, wheelMass: 40,
    createdAt: T, updatedAt: T,
  };

  /** The same row as the reader hands it back: the discriminant is not a field. */
  const { type: _chassisType, ...VALID_CHASSIS_ROW } = VALID_CHASSIS;

  const VALID_RANGER = {
    type: "circuit-part", id: "cp3", circuitId: "ci1", componentId: "vl53l0x", label: "Daljinar",
    x: -60, y: 120, rotation: 180, mount: "front", createdAt: T, updatedAt: T,
  };

  const VALID_WIRE = {
    type: "circuit-wire", id: "cw1", circuitId: "ci1",
    fromPartId: "cp1", fromPinId: "D9", toPartId: "cp2", toPinId: "1", colour: "yellow",
    createdAt: T, updatedAt: T,
  };

  /** The whole module in one file, which is how the writer emits it: parents first. */
  const WHOLE = [VALID_CIRCUIT, VALID_CHASSIS, VALID_PART, VALID_RESISTOR, VALID_WIRE];

  function parseElectronicsFile(rows: readonly Record<string, unknown>[], mode?: ImportMode) {
    return parseImportArchive(
      emptyInputWith(
        baseFiles({ fileContents: { "data/electronics.ndjson": ndjson(rows) } }),
        mode === undefined ? {} : { mode },
      ),
    );
  }

  it("reads the four types back", () => {
    const result = parseElectronicsFile(WHOLE);
    expect(result.problems).toEqual([]);
    expect(result.data?.circuits).toHaveLength(1);
    expect(result.data?.circuitChassis).toHaveLength(1);
    expect(result.data?.circuitParts).toHaveLength(2);
    expect(result.data?.circuitWires).toHaveLength(1);
  });

  it("keeps an absent value ABSENT rather than turning it into a null", () => {
    // The board takes no value and the resistor does. A reader that wrote
    // `value: null` for the board would hand the store a third state the
    // column does not have, and would make a round trip compare unequal.
    const parts = parseElectronicsFile(WHOLE).data?.circuitParts ?? [];
    expect("value" in (parts[0] ?? {})).toBe(false);
    expect(parts[1]?.value).toBe(220);
  });

  it("accepts a componentId this build has never heard of, and gives it no reference rule", () => {
    // The catalogue ships with the application, so a part names something that
    // is not a row anywhere — `foodRef`'s arrangement one module over. Refusing
    // it here would make a corrected datasheet an archive that no longer
    // restores; `circuitProblems` draws it as a placeholder instead.
    const result = parseElectronicsFile([
      VALID_CIRCUIT,
      { ...VALID_PART, componentId: "arduino-uno-r5" },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.data?.circuitParts[0]?.componentId).toBe("arduino-uno-r5");
  });

  it("accepts a wire whose two ends are the same pin, because a merge can make one", () => {
    // No store writes it — `validateWire` refuses it — but field-level LWW can
    // merge two honest edits into one, and migration 067 has no CHECK against
    // it on purpose. Refusing it here would make an archive unrestorable over a
    // row the database it came from was willing to hold.
    const result = parseElectronicsFile([
      VALID_CIRCUIT,
      VALID_PART,
      { ...VALID_WIRE, toPartId: "cp1", toPinId: "D9" },
    ]);
    expect(result.problems).toEqual([]);
  });

  it("refuses a row whose field migration 067's own CHECK would refuse", () => {
    const bad = (row: Record<string, unknown>) =>
      parseElectronicsFile([VALID_CIRCUIT, row]).problems.map((problem) => problem.detail);
    expect(bad({ ...VALID_PART, rotation: 37 })).toEqual(["rotation"]);
    expect(bad({ ...VALID_PART, x: 100_001 })).toEqual(["x"]);
    expect(bad({ ...VALID_PART, y: "0" })).toEqual(["y"]);
    expect(bad({ ...VALID_PART, value: 0 })).toEqual(["value"]);
    expect(bad({ ...VALID_PART, componentId: "" })).toEqual(["componentId"]);
    expect(bad({ ...VALID_PART, label: "x".repeat(121) })).toEqual(["label"]);
    expect(bad({ ...VALID_CIRCUIT, id: "ci2", name: "  " })).toEqual(["name"]);
    expect(bad({ ...VALID_CIRCUIT, id: "ci2", notes: "x".repeat(8001) })).toEqual(["notes"]);
  });

  it("refuses an id long enough to be a document rather than an identifier", () => {
    // The bare `nonEmptyStr` this file used everywhere caps nothing, and
    // `RestoreStore` writes with prepared statements rather than through
    // `validatePart` — so without a bound HERE a ten-megabyte `componentId`
    // lands in a column whose only CHECK is that the string is not empty. ELEC
    // is where that was first noticed; `idStr` now answers it for every module,
    // and the suite above this one checks the rest of them.
    const long = "x".repeat(MAX_ID_LENGTH + 1);
    const bad = (row: Record<string, unknown>) =>
      parseElectronicsFile([VALID_CIRCUIT, row]).problems.map((problem) => problem.detail);
    expect(bad({ ...VALID_PART, componentId: long })).toEqual(["componentId"]);
    expect(bad({ ...VALID_PART, id: long })).toEqual(["id"]);
    expect(
      parseElectronicsFile([
        VALID_CIRCUIT, VALID_PART, VALID_RESISTOR, { ...VALID_WIRE, toPinId: long },
      ]).problems.map((problem) => problem.detail),
    ).toEqual(["toPinId"]);
  });

  it("refuses a colour that is not one of the nine jumpers", () => {
    // „magenta" is a perfectly valid CSS colour and not a wire anybody owns.
    const result = parseElectronicsFile([
      VALID_CIRCUIT, VALID_PART, VALID_RESISTOR, { ...VALID_WIRE, colour: "magenta" },
    ]);
    expect(result.problems.map((problem) => problem.detail)).toEqual(["colour"]);
  });

  it("reads the machine and the mount a 1.41.0 archive carries", () => {
    const result = parseElectronicsFile([VALID_CIRCUIT, VALID_CHASSIS, VALID_RANGER]);
    expect(result.problems).toEqual([]);
    expect(result.data?.circuitChassis).toEqual([VALID_CHASSIS_ROW]);
    expect(result.data?.circuitParts[0]?.mount).toBe("front");
  });

  it("keeps an absent mount ABSENT rather than turning it into a null", () => {
    // `value`'s rule one column over, and the same reason: NULL is what the
    // column holds for a part nobody bolted to the machine, and a reader that
    // wrote `mount: null` would hand the store a third state and break a round
    // trip that compares equal.
    const parts = parseElectronicsFile([VALID_CIRCUIT, VALID_PART]).data?.circuitParts ?? [];
    expect("mount" in (parts[0] ?? {})).toBe(false);
  });

  it("refuses a mount that is not one of the five faces", () => {
    // „bottom" is where the wheels are.
    const result = parseElectronicsFile([VALID_CIRCUIT, { ...VALID_RANGER, mount: "bottom" }]);
    expect(result.problems.map((problem) => problem.detail)).toEqual(["mount"]);
  });

  it("refuses a machine whose field migration 068's own CHECK would refuse", () => {
    const bad = (row: Record<string, unknown>) =>
      parseElectronicsFile([VALID_CIRCUIT, row]).problems.map((problem) => problem.detail);
    expect(bad({ ...VALID_CHASSIS, shape: "hexapod" })).toEqual(["shape"]);
    // Zero with the negatives: a body of no length has no inertia, and Gazebo
    // simulates that rather than refusing it.
    expect(bad({ ...VALID_CHASSIS, bodyLength: 0 })).toEqual(["bodyLength"]);
    expect(bad({ ...VALID_CHASSIS, wheelRadius: -1 })).toEqual(["wheelRadius"]);
    expect(bad({ ...VALID_CHASSIS, bodyWidth: 501 })).toEqual(["bodyWidth"]);
    expect(bad({ ...VALID_CHASSIS, bodyMass: 100_001 })).toEqual(["bodyMass"]);
    expect(bad({ ...VALID_CHASSIS, wheelMass: "40" })).toEqual(["wheelMass"]);
    // Every one is required — half a chassis is the state the table exists to
    // make unrepresentable.
    expect(bad({ ...VALID_CHASSIS, wheelBase: undefined })).toEqual(["wheelBase"]);
  });

  it("refuses wheels no further apart than they are wide, which SQLite would refuse next", () => {
    const bad = (row: Record<string, unknown>) =>
      parseElectronicsFile([VALID_CIRCUIT, row]).problems.map((problem) => problem.detail);
    expect(bad({ ...VALID_CHASSIS, wheelTrack: 2.5, wheelWidth: 2.5 })).toEqual(["wheelTrack"]);
    expect(bad({ ...VALID_CHASSIS, wheelTrack: 2, wheelWidth: 2.5 })).toEqual(["wheelTrack"]);
  });

  it("refuses a second machine for one circuit as the duplicate it is", () => {
    // `circuitId` is the key, so „two machines for this circuit" arrives as the
    // ordinary duplicate-id refusal rather than as a silent last-one-wins.
    const result = parseElectronicsFile([
      VALID_CIRCUIT, VALID_CHASSIS, { ...VALID_CHASSIS, bodyLength: 21 },
    ]);
    expect(result.problems.map((problem) => problem.code)).toEqual(["duplicate-id"]);
  });

  describe("real foreign keys: circuit-part.circuitId, circuit-wire.circuitId/fromPartId/toPartId", () => {
    it("a restore leaves out a part whose circuit the archive lacks", () => {
      const result = parseElectronicsFile([{ ...VALID_PART, circuitId: "ghost" }]);
      expect(result.problems).toContainEqual({
        severity: "warning", code: "unknown-reference", path: "data/electronics.ndjson", line: 1,
        detail: "circuitId=ghost",
      });
      expect(settledOf(result)).toEqual([["circuit-part", "left out", null]]);
    });

    it("refuses a wire naming a part the archive does not carry, from either end", () => {
      const details = parseElectronicsFile([
        VALID_CIRCUIT, VALID_PART, { ...VALID_WIRE, toPartId: "ghost" },
      ]).problems.map((problem) => problem.detail);
      expect(details).toEqual(["toPartId=ghost"]);

      const fromEnd = parseElectronicsFile([
        VALID_CIRCUIT, VALID_RESISTOR, { ...VALID_WIRE, fromPartId: "ghost", toPartId: "cp2" },
      ]).problems.map((problem) => problem.detail);
      expect(fromEnd).toEqual(["fromPartId=ghost"]);
    });

    it("takes a circuit's machine AND its parts AND its wires when the circuit is not there", () => {
      // The cascade the fixpoint exists for, and it takes two sweeps: the
      // machine and the parts go on the first because their circuit dangles,
      // and the wire goes on the second because the parts it names are now
      // gone. A single pass would leave the wire behind and the restore would
      // fail on a foreign key.
      const result = parseElectronicsFile(
        [VALID_CHASSIS, VALID_PART, VALID_RESISTOR, VALID_WIRE],
        "import",
      );
      expect(result.data?.circuitChassis).toEqual([]);
      expect(result.data?.circuitParts).toEqual([]);
      expect(result.data?.circuitWires).toEqual([]);
      expect(result.dropped).toEqual([
        { module: "electronics", type: "circuit-chassis", reason: "unknown-reference", detail: "circuitId=ci1" },
        { module: "electronics", type: "circuit-part", reason: "unknown-reference", detail: "circuitId=ci1" },
        { module: "electronics", type: "circuit-part", reason: "unknown-reference", detail: "circuitId=ci1" },
        { module: "electronics", type: "circuit-wire", reason: "unknown-reference", detail: "circuitId=ci1" },
      ]);
    });
  });

  it("reads a pre-1.40.0 archive, which carries no circuits at all, as an empty one", () => {
    const files = baseFiles({ schemaVersion: "1.39.0" });
    const manifest = JSON.parse(files.get("manifest.json") ?? "{}") as {
      checksums: Record<string, string>;
    };
    // A 1.39 writer produced neither the file nor its checksum.
    delete manifest.checksums["data/electronics.ndjson"];
    files.delete("data/electronics.ndjson");
    files.set("manifest.json", JSON.stringify(manifest));

    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toEqual([]);
    expect(result.data).toMatchObject({
      circuits: [], circuitChassis: [], circuitParts: [], circuitWires: [],
    });
  });
});

describe("parseImportArchive — FIT training & body (ADR-081 slice b / 1.37.0)", () => {
  const T = "2026-07-01T00:00:00.000Z";

  const VALID_FIT_EXERCISE = {
    type: "fit-exercise", id: "fex1", profileId: "profile1", name: "Čučanj", nameEn: "Squat",
    primaryMuscles: ["kvadriceps"], secondaryMuscles: [], equipment: "sipka", pattern: "cucanj",
    unilateral: false, metric: "weight_reps", notes: "", createdAt: T, updatedAt: T,
  };

  const VALID_FIT_ROUTINE = {
    type: "fit-routine", id: "fr1", profileId: "profile1", name: "Push dan", notes: "",
    createdAt: T, updatedAt: T,
  };

  const VALID_FIT_ROUTINE_ITEM = {
    type: "fit-routine-item", id: "fri1", profileId: "profile1", routineId: "fr1", position: 0,
    exerciseRef: "catalogue:bench-press", label: "Potisak sa klupe",
    targetSets: 4, targetRepsMin: 6, targetRepsMax: 10, targetSeconds: null, targetWeightKg: null, targetDistanceM: null, restSeconds: null, createdAt: T, updatedAt: T,
  };

  const VALID_FIT_WORKOUT = {
    type: "fit-workout", id: "fw1", profileId: "profile1", day: "2026-07-01",
    startedAt: "2026-07-01T17:00:00.000Z", endedAt: "2026-07-01T18:00:00.000Z",
    routineRef: null, routineLabel: "", notes: "",
    createdAt: "2026-07-01T17:00:00.000Z", updatedAt: "2026-07-01T18:00:00.000Z",
  };

  const VALID_FIT_WORKOUT_SET = {
    type: "fit-workout-set", id: "fws1", profileId: "profile1", workoutId: "fw1", position: 0,
    exerciseRef: "catalogue:bench-press", label: "Potisak sa klupe", metric: "weight_reps",
    primaryMuscles: ["grudi"], kind: "working",
    weightKg: 80, reps: 8, seconds: null, distanceM: null, rir: null,
    createdAt: "2026-07-01T17:05:00.000Z", updatedAt: "2026-07-01T17:05:00.000Z",
  };

  const VALID_FIT_MEASUREMENT = {
    type: "fit-measurement", profileId: "profile1", day: "2026-07-01", weightKg: 82.4,
    bodyFatPercent: null, muscle: null, waterPercent: null,
    circumferences: { neck: null, chest: null, upperArm: null, waist: null, hip: null, thigh: null },
    createdAt: T, updatedAt: T,
  };

  const VALID_FIT_BODY_PROFILE = {
    type: "fit-body-profile", profileId: "profile1", sex: "male", birthDate: "1996-03-14",
    heightCm: 181, activity: "moderate", createdAt: T, updatedAt: T,
  };

  function parseFitnessFile(rows: readonly Record<string, unknown>[], mode?: ImportMode) {
    return parseImportArchive(
      emptyInputWith(
        baseFiles({ fileContents: { "data/fitness.ndjson": ndjson(rows) } }),
        mode === undefined ? {} : { mode },
      ),
    );
  }

  const invalidDetails = (result: ReturnType<typeof parseFitnessFile>): (string | undefined)[] =>
    result.problems.filter((problem) => problem.code === "invalid-record").map((p) => p.detail);

  describe("closed vocabularies", () => {
    it.each([
      ["metric", { ...VALID_FIT_EXERCISE, metric: "cardio" }],
      ["equipment", { ...VALID_FIT_EXERCISE, equipment: "sprava-za-mucenje" }],
      ["pattern", { ...VALID_FIT_EXERCISE, pattern: "nepoznat" }],
      ["primaryMuscles[0]", { ...VALID_FIT_EXERCISE, primaryMuscles: ["bicepsi-nogu"] }],
      ["secondaryMuscles[0]", { ...VALID_FIT_EXERCISE, secondaryMuscles: ["bicepsi-nogu"] }],
    ])("refuses an exercise with an unknown %s, naming the field", (detail, row) => {
      expect(invalidDetails(parseFitnessFile([row]))).toEqual([detail]);
    });

    it("refuses a logged set with a kind outside SET_KINDS", () => {
      const result = parseFitnessFile([VALID_FIT_WORKOUT, { ...VALID_FIT_WORKOUT_SET, kind: "varanje" }]);
      expect(invalidDetails(result)).toEqual(["kind"]);
    });

    it("refuses a logged set with a metric outside EXERCISE_METRICS", () => {
      const result = parseFitnessFile([VALID_FIT_WORKOUT, { ...VALID_FIT_WORKOUT_SET, metric: "cardio" }]);
      expect(invalidDetails(result)).toEqual(["metric"]);
    });

    it("refuses a logged set whose primaryMuscles names something outside MUSCLE_GROUPS", () => {
      const result = parseFitnessFile([
        VALID_FIT_WORKOUT,
        { ...VALID_FIT_WORKOUT_SET, primaryMuscles: ["bicepsi-nogu"] },
      ]);
      expect(invalidDetails(result)).toEqual(["primaryMuscles[0]"]);
    });

    it("refuses a body profile with a sex outside BODY_SEXES", () => {
      expect(invalidDetails(parseFitnessFile([{ ...VALID_FIT_BODY_PROFILE, sex: "other" }]))).toEqual([
        "sex",
      ]);
    });

    it("refuses a body profile with an activity outside ACTIVITY_LEVELS", () => {
      expect(
        invalidDetails(parseFitnessFile([{ ...VALID_FIT_BODY_PROFILE, activity: "ekstremna" }])),
      ).toEqual(["activity"]);
    });
  });

  describe("exerciseRef / routineRef — shape only, never a reference lookup", () => {
    it("accepts an exerciseRef naming a catalogue slug and one naming a user exercise this archive does not carry", () => {
      const result = parseFitnessFile([
        VALID_FIT_ROUTINE,
        { ...VALID_FIT_ROUTINE_ITEM, exerciseRef: "catalogue:bench-press" },
        VALID_FIT_WORKOUT,
        // Names a user exercise that is not in this archive at all — exactly
        // what a soft-deleted one looks like from the reader's side, since it
        // has no way to tell "deleted" from "never carried" apart, and neither
        // is a reason to refuse a session that actually happened.
        { ...VALID_FIT_WORKOUT_SET, exerciseRef: "user:davno-obrisana" },
      ]);
      expect(result.problems).toEqual([]);
      expect(result.data?.fitRoutineItems[0]?.exerciseRef).toBe("catalogue:bench-press");
      expect(result.data?.fitWorkoutSets[0]?.exerciseRef).toBe("user:davno-obrisana");
    });

    it("refuses an exerciseRef of the wrong shape", () => {
      const result = parseFitnessFile([VALID_FIT_ROUTINE, { ...VALID_FIT_ROUTINE_ITEM, exerciseRef: "bench-press" }]);
      expect(invalidDetails(result)).toEqual(["exerciseRef"]);
    });

    it("accepts a workout whose routineRef names no routine in this archive, and one that is null", () => {
      const result = parseFitnessFile([
        { ...VALID_FIT_WORKOUT, routineRef: "routine-not-in-this-archive" },
        { ...VALID_FIT_WORKOUT, id: "fw2", routineRef: null },
      ]);
      expect(result.problems).toEqual([]);
      expect(result.data?.fitWorkouts.map((w) => w.routineRef)).toEqual([
        "routine-not-in-this-archive", null,
      ]);
    });
  });

  describe("real foreign keys: fit-routine-item.routineId, fit-workout-set.workoutId", () => {
    it("a restore leaves out a routine item whose routine the archive lacks", () => {
      const result = parseFitnessFile([{ ...VALID_FIT_ROUTINE_ITEM, routineId: "ghost" }]);
      expect(result.problems).toEqual([
        {
          severity: "warning", code: "unknown-reference", path: "data/fitness.ndjson", line: 1,
          detail: "routineId=ghost",
        },
      ]);
      expect(settledOf(result)).toEqual([["fit-routine-item", "left out", "Potisak sa klupe"]]);
    });

    it("a restore leaves out a logged set whose workout the archive lacks", () => {
      const result = parseFitnessFile([{ ...VALID_FIT_WORKOUT_SET, workoutId: "ghost" }]);
      expect(result.problems).toEqual([
        {
          severity: "warning", code: "unknown-reference", path: "data/fitness.ndjson", line: 1,
          detail: "workoutId=ghost",
        },
      ]);
      expect(settledOf(result)).toEqual([["fit-workout-set", "left out", "Potisak sa klupe"]]);
    });

    it("drops a set whose workout is dangling in import mode", () => {
      const result = parseFitnessFile([{ ...VALID_FIT_WORKOUT_SET, workoutId: "ghost" }], "import");
      expect(result.data?.fitWorkoutSets).toEqual([]);
      expect(result.dropped).toEqual([
        { module: "fitness", type: "fit-workout-set", reason: "unknown-reference", detail: "workoutId=ghost" },
      ]);
    });
  });

  describe("the two schema invariants a hand-edited archive could break", () => {
    it("refuses a second workout left open in this profile — fit_workouts_profile_open", () => {
      const result = parseFitnessFile([
        { ...VALID_FIT_WORKOUT, id: "fw1", endedAt: null },
        {
          ...VALID_FIT_WORKOUT, id: "fw2", day: "2026-07-02",
          startedAt: "2026-07-02T17:00:00.000Z", endedAt: null,
        },
      ]);
      expect(result.problems).toEqual([
        { severity: "error", code: "invalid-record", path: "data/fitness.ndjson", line: 2, detail: "endedAt" },
      ]);
    });

    it("drops every open workout past the first in import mode, cascading its sets away", () => {
      const result = parseFitnessFile(
        [
          { ...VALID_FIT_WORKOUT, id: "fw1", endedAt: null },
          {
            ...VALID_FIT_WORKOUT, id: "fw2", day: "2026-07-02",
            startedAt: "2026-07-02T17:00:00.000Z", endedAt: null,
          },
          { ...VALID_FIT_WORKOUT_SET, id: "fws2", workoutId: "fw2" },
        ],
        "import",
      );
      expect(result.data?.fitWorkouts.map((w) => w.id)).toEqual(["fw1"]);
      expect(result.data?.fitWorkoutSets).toEqual([]);
    });

    it("refuses a second measurement for one profile on one day — the table's own PRIMARY KEY", () => {
      const result = parseFitnessFile([VALID_FIT_MEASUREMENT, { ...VALID_FIT_MEASUREMENT, weightKg: 81 }]);
      expect(result.problems).toEqual([
        {
          severity: "error", code: "duplicate-id", path: "data/fitness.ndjson", line: 2,
          detail: "profileId=profile1,day=2026-07-01",
        },
      ]);
    });
  });

  describe("cross-field rules restated from migration 060's own table CHECKs", () => {
    it("refuses a routine item whose rep range runs backwards", () => {
      const result = parseFitnessFile([
        VALID_FIT_ROUTINE,
        { ...VALID_FIT_ROUTINE_ITEM, targetRepsMin: 10, targetRepsMax: 5 },
      ]);
      expect(invalidDetails(result)).toEqual(["targetRepsMax"]);
    });

    it("reads a 1.37.0 routine item — which carries none of the four targets — as stating none of them", () => {
      // The backward-compatibility promise of interchange 1.39.0, and the one
      // that would fail SILENTLY without a test: every archive written before
      // migration 061 omits these properties entirely, so they arrive as
      // `undefined` rather than `null`. A validator that only special-cases
      // `null` would refuse every routine item in every existing backup.
      const {
        targetSeconds: _s,
        targetWeightKg: _w,
        targetDistanceM: _d,
        restSeconds: _r,
        ...oldFormat
      } = VALID_FIT_ROUTINE_ITEM;
      const result = parseFitnessFile([VALID_FIT_ROUTINE, oldFormat]);
      expect(invalidDetails(result)).toEqual([]);
      expect(result.data?.fitRoutineItems[0]).toMatchObject({
        id: "fri1",
        targetSets: 4,
        targetSeconds: null,
        targetWeightKg: null,
        targetDistanceM: null,
        restSeconds: null,
      });
    });

    it("refuses a rest that is not whole seconds, and accepts a rest of zero", () => {
      // Zero is a real prescription — straight into the next set — and is a
      // different statement from `null`, which means the routine has no opinion.
      const bad = parseFitnessFile([
        VALID_FIT_ROUTINE,
        { ...VALID_FIT_ROUTINE_ITEM, restSeconds: 90.5 },
      ]);
      expect(invalidDetails(bad)).toEqual(["restSeconds"]);

      const zero = parseFitnessFile([
        VALID_FIT_ROUTINE,
        { ...VALID_FIT_ROUTINE_ITEM, restSeconds: 0 },
      ]);
      expect(invalidDetails(zero)).toEqual([]);
      expect(zero.data?.fitRoutineItems[0]).toMatchObject({ restSeconds: 0 });
    });

    it("refuses a hold of zero seconds, which is not a prescription", () => {
      const result = parseFitnessFile([
        VALID_FIT_ROUTINE,
        { ...VALID_FIT_ROUTINE_ITEM, targetSeconds: 0 },
      ]);
      expect(invalidDetails(result)).toEqual(["targetSeconds"]);
    });

    it("accepts a bodyweight target of zero added kilograms", () => {
      const result = parseFitnessFile([
        VALID_FIT_ROUTINE,
        { ...VALID_FIT_ROUTINE_ITEM, targetWeightKg: 0 },
      ]);
      expect(invalidDetails(result)).toEqual([]);
      expect(result.data?.fitRoutineItems[0]).toMatchObject({ targetWeightKg: 0 });
    });

    it("refuses a measurement's muscle reading with an unknown unit", () => {
      const result = parseFitnessFile([{ ...VALID_FIT_MEASUREMENT, muscle: { unit: "lbs", value: 30 } }]);
      expect(invalidDetails(result)).toEqual(["muscle.unit"]);
    });

    it("refuses a measurement's body-fat percentage at the boundary — 0 and 100 are both excluded", () => {
      expect(
        invalidDetails(parseFitnessFile([{ ...VALID_FIT_MEASUREMENT, bodyFatPercent: 0 }])),
      ).toEqual(["bodyFatPercent"]);
      expect(
        invalidDetails(parseFitnessFile([{ ...VALID_FIT_MEASUREMENT, bodyFatPercent: 100 }])),
      ).toEqual(["bodyFatPercent"]);
    });
  });

  it("refuses a FIT training row filed in somebody else's data file", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/notes.ndjson": ndjson([VALID_FIT_EXERCISE]) } })),
    );
    expect(invalidDetails(result)).toEqual(["type"]);
  });
});

describe("parseImportArchive — note categories (NOTE-002 / 1.27.0)", () => {
  const VALID_NOTE_CATEGORY = {
    type: "note-category", id: "nc1", profileId: "profile1", name: "sastanak", color: "zlato",
    createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
  };

  function parseNotesFile(rows: readonly Record<string, unknown>[], schemaVersion?: string) {
    return parseImportArchive(
      emptyInputWith(
        baseFiles({
          ...(schemaVersion === undefined ? {} : { schemaVersion }),
          fileContents: { "data/notes.ndjson": ndjson(rows) },
        }),
      ),
    );
  }

  const invalidDetails = (result: ReturnType<typeof parseNotesFile>): (string | undefined)[] =>
    result.problems.filter((problem) => problem.code === "invalid-record").map((p) => p.detail);

  it("carries a category through field for field", () => {
    const result = parseNotesFile([VALID_NOTE_CATEGORY]);
    expect(result.problems).toEqual([]);
    expect(result.data?.noteCategories).toEqual([
      {
        id: "nc1", profileId: "profile1", name: "sastanak", color: "zlato",
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ]);
  });

  it("accepts a null colour and refuses one outside the FOLDER palette", () => {
    expect(parseNotesFile([{ ...VALID_NOTE_CATEGORY, color: null }]).problems).toEqual([]);
    // One palette, one check: a colour the folder door refuses cannot enter
    // through the category one either.
    for (const color of ["neon", "", "ZLATO", 1]) {
      expect(
        invalidDetails(parseNotesFile([{ ...VALID_NOTE_CATEGORY, color }])),
        String(color),
      ).toEqual(["color"]);
    }
  });

  it("refuses a malformed row, naming the field", () => {
    expect(invalidDetails(parseNotesFile([{ ...VALID_NOTE_CATEGORY, name: "" }]))).toEqual(["name"]);
    expect(invalidDetails(parseNotesFile([{ ...VALID_NOTE_CATEGORY, id: "" }]))).toEqual(["id"]);
    expect(invalidDetails(parseNotesFile([{ ...VALID_NOTE_CATEGORY, updatedAt: "juče" }]))).toEqual([
      "updatedAt",
    ]);
  });

  it("refuses a second row with the same id", () => {
    const result = parseNotesFile([VALID_NOTE_CATEGORY, { ...VALID_NOTE_CATEGORY, name: "druga" }]);
    expect(result.problems).toEqual([
      { severity: "error", code: "duplicate-id", path: "data/notes.ndjson", line: 2, detail: "nc1" },
    ]);
  });

  it("refuses a note-category outside data/notes.ndjson", () => {
    const result = parseImportArchive(
      emptyInputWith(
        baseFiles({ fileContents: { "data/tasks.ndjson": ndjson([VALID_NOTE_CATEGORY]) } }),
      ),
    );
    expect(result.problems).toEqual([
      { severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 1, detail: "type" },
    ]);
  });

  it("attaches a note to its category", () => {
    const result = parseNotesFile([VALID_NOTE_CATEGORY, { ...VALID_NOTE, categoryId: "nc1" }]);
    expect(result.problems).toEqual([]);
    expect(result.data?.notes[0]?.categoryId).toBe("nc1");
  });

  it("a restore keeps a note whose category the archive lacks, uncategorized, and names its line", () => {
    const result = parseNotesFile([VALID_NOTE_CATEGORY, { ...VALID_NOTE, categoryId: "nema-je" }]);
    expect(result.problems).toEqual([
      {
        severity: "warning",
        code: "unknown-reference",
        path: "data/notes.ndjson",
        line: 2,
        detail: "categoryId=nema-je",
      },
    ]);
    expect(settledOf(result)).toEqual([["note", "kept", "Beleška"]]);
    expect(result.data?.notes[0]?.categoryId).toBeNull();
  });

  it("import mode DETACHES instead: the note keeps its body, uncategorized", () => {
    const broken = { ...VALID_NOTE_CATEGORY, name: "" };
    const note = { ...VALID_NOTE, categoryId: "nc1" };
    const result = parseImportArchive(
      importInputWith(baseFiles({ fileContents: { "data/notes.ndjson": ndjson([broken, note]) } })),
    );

    expect(result.data?.noteCategories).toEqual([]);
    expect(result.data?.notes).toHaveLength(1);
    expect(result.data?.notes[0]?.categoryId).toBeNull();
    expect(result.data?.notes[0]?.title).toBe("Beleška");
  });

  it("defaults an ABSENT categoryId to null, in every era", () => {
    const { categoryId: _categoryId, ...withoutCategory } = { ...VALID_NOTE, categoryId: null };
    for (const schemaVersion of ["1.0.0", "1.17.0", "1.26.0", INTERCHANGE_SCHEMA_VERSION]) {
      const result = parseNotesFile([withoutCategory], schemaVersion);
      expect(result.problems, schemaVersion).toEqual([]);
      expect(result.data?.notes[0]?.categoryId, schemaVersion).toBeNull();
    }
  });

  it("validates a PRESENT categoryId strictly in every era — leniency covers absence only", () => {
    for (const schemaVersion of ["1.0.0", "1.26.0", INTERCHANGE_SCHEMA_VERSION]) {
      expect(
        invalidDetails(parseNotesFile([{ ...VALID_NOTE, categoryId: "" }], schemaVersion)),
        schemaVersion,
      ).toEqual(["categoryId"]);
      expect(
        invalidDetails(parseNotesFile([{ ...VALID_NOTE, categoryId: 7 }], schemaVersion)),
        schemaVersion,
      ).toEqual(["categoryId"]);
    }
  });

  it("has no parentId to nest by — a category tree would be a folder tree", () => {
    // A writer that invented one is simply ignored: nothing reads the key, and
    // the row is accepted as the flat thing it is.
    const result = parseNotesFile([{ ...VALID_NOTE_CATEGORY, parentId: "nc-ghost" }]);
    expect(result.problems).toEqual([]);
    expect(result.data?.noteCategories[0]).not.toHaveProperty("parentId");
  });
});

describe("parseImportArchive — schema version", () => {
  it("is 1.42.0 for this build", () => {
    expect(INTERCHANGE_SCHEMA_VERSION).toBe("1.42.0");
  });

  it("is exactly what buildExportArchive stamps into its own manifest", () => {
    const archive = buildExportArchive(emptyExportInput());
    const manifest = JSON.parse(archive.files.get("manifest.json") ?? "") as { schemaVersion: string };
    // Two constants, one contract: this is what stops the writer and the
    // reader drifting a version apart (see either constant's own doc).
    expect(manifest.schemaVersion).toBe(INTERCHANGE_SCHEMA_VERSION);
  });

  it("accepts the exact current version", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ schemaVersion: INTERCHANGE_SCHEMA_VERSION })),
    );
    expect(result.problems).toEqual([]);
    expect(result.data).not.toBeNull();
  });

  // The whole reason CAL-007 bumped the MINOR rather than the patch: an
  // archive written before `person` existed carries strictly fewer record
  // types than this build knows, so it still restores, unchanged.
  it("accepts an older minor — a 1.0 archive still parses here", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.0.0" })));
    expect(result.problems).toEqual([]);
    expect(result.data).not.toBeNull();
  });

  // And the same for the minor ADR-028 superseded.
  it("accepts an older minor — a 1.1 archive still parses here", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.1.0" })));
    expect(result.problems).toEqual([]);
    expect(result.data).not.toBeNull();
  });

  // And for the one ADR-029 superseded.
  it("accepts an older minor — a 1.2 archive still parses here", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.2.0" })));
    expect(result.problems).toEqual([]);
    expect(result.data).not.toBeNull();
  });

  // And for the one migration 023's tags superseded: a 1.3 archive carries no
  // `task-tag` row at all, which is exactly what an untagged profile looks like
  // — hence no era flag for a whole absent record type.
  it("accepts an older minor — a 1.3 archive still parses here", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.3.0" })));
    expect(result.problems).toEqual([]);
    expect(result.data).toMatchObject({ taskTags: [], taskTagLinks: [] });
  });

  // And for the one migration 024's attachments have just superseded: a 1.4
  // archive carries no `task-attachment` row at all, which is exactly what a
  // profile with no files hung off its tasks looks like — the same reason a
  // whole absent record type needs no era flag.
  it("accepts an older minor — a 1.4 archive still parses here", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.4.0" })));
    expect(result.problems).toEqual([]);
    expect(result.data).toMatchObject({ taskAttachments: [] });
  });

  // And for the one ADR-037's dependencies have just superseded: a 1.7 archive
  // carries no `task-dependency` row, which is exactly what a profile whose
  // tasks nobody ordered looks like — the same "absent type needs no era flag"
  // reading as the tags above.
  it("accepts an older minor — a 1.7 archive still parses here", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.7.0" })));
    expect(result.problems).toEqual([]);
    expect(result.data).toMatchObject({ taskDependencies: [] });
  });

  // And for the one ADR-041's dashboard background has just superseded: a 1.8
  // archive carries no `dashboard-settings` row at all, which is exactly what
  // a profile that never chose a background looks like — hence, again, no era
  // flag for a whole absent record type.
  it("accepts an older minor — a 1.8 archive still parses here, dashboard settings empty", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.8.0" })));
    expect(result.problems).toEqual([]);
    expect(result.data).toMatchObject({ dashboardSettings: [] });
  });

  it("accepts an older patch", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.0.7" })));
    expect(result.problems).toEqual([]);
    expect(result.data).not.toBeNull();
  });

  // And for the one ADR-042's cloze fields have just superseded: a 1.9 archive
  // carries no `kind` on any card, which is exactly what a profile of only
  // basic cards looks like — an optional-with-a-default needs no era flag.
  it("accepts an older minor — a 1.9 archive still parses here", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.9.0" })));
    expect(result.problems).toEqual([]);
    expect(result.data).not.toBeNull();
  });

  // And for the one ADR-045's dashboard layout superseded: a 1.10 archive
  // carries no `dashboard-widget` row at all, which is exactly what a profile
  // that never rearranged its dashboard looks like — hence, again, no era flag
  // for a whole absent record type.
  it("accepts an older minor — a 1.10 archive still parses here, the layout empty", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.10.0" })));
    expect(result.problems).toEqual([]);
    expect(result.data).toMatchObject({ dashboardWidgets: [] });
  });

  // And for the one ADR-046's steps superseded: a 1.11 archive carries no
  // `problemSteps` on any card, which is exactly what a profile of cards with
  // no worked solution looks like.
  it("accepts an older minor — a 1.11 archive still parses here", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.11.0" })));
    expect(result.problems).toEqual([]);
    expect(result.data).not.toBeNull();
  });

  // And for the one STUDY-007's preferences superseded: a 1.12 archive carries
  // no `study-settings` row at all, which is exactly what a profile that never
  // touched its retention or its daily caps looks like — a whole absent record
  // type, so again no era flag, and the defaults stand.
  it("accepts an older minor — a 1.12 archive still parses here, the preferences empty", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.12.0" })));
    expect(result.problems).toEqual([]);
    expect(result.data).toMatchObject({ studySettings: [] });
  });

  // And for the one STUDY-001's materials superseded: a 1.13 archive carries
  // neither a `subject-attachment` nor a `subject-note-link` row, which is
  // exactly what a profile whose subjects hold no files and no filed notes looks
  // like — two whole absent record types, so again no era flag.
  it("accepts an older minor — a 1.13 archive still parses here, both new types empty", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.13.0" })));
    expect(result.problems).toEqual([]);
    expect(result.data).toMatchObject({ subjectAttachments: [], subjectNoteLinks: [] });
  });

  // And for the one CAL-009's templates superseded: a 1.14 archive carries no
  // `event-template` row at all, which is exactly what a profile that never
  // saved an event as a template looks like — a whole absent record type, so
  // again no era flag.
  it("accepts an older minor — a 1.14 archive still parses here, the templates empty", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.14.0" })));
    expect(result.problems).toEqual([]);
    expect(result.data).toMatchObject({ eventTemplates: [] });
  });

  // And for the one ADR-050's four views have just superseded: a 1.15 archive
  // carries no `viewConfig` on any task list, which is exactly what a profile
  // whose lists had no fourth view to configure looks like — an
  // optional-with-a-default, so again no era flag.
  it("accepts an older minor — a 1.15 archive still parses here", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.15.0" })));
    expect(result.problems).toEqual([]);
    expect(result.data).not.toBeNull();
  });

  // And for the one NOTE-002's per-folder view has just superseded: a 1.16
  // archive carries no `defaultView` on any note folder, which is exactly what
  // a profile whose folders had one shape to be drawn in looks like — an
  // optional-with-a-default, so again no era flag.
  it("accepts an older minor — a 1.16 archive still parses here", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.16.0" })));
    expect(result.problems).toEqual([]);
    expect(result.data).not.toBeNull();
  });

  // And for the one ADR-054's term superseded: a 1.19 archive carries no
  // `calendar-settings` row at all, which is exactly what a profile that never
  // set its semester dates looks like — a whole absent record type, so again
  // no era flag, and the Semestar view keeps sliding.
  it("accepts an older minor — a 1.19 archive still parses here, the term unset", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.19.0" })));
    expect(result.problems).toEqual([]);
    expect(result.data).toMatchObject({ calendarSettings: [] });
  });

  it("accepts a newer patch", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.20.7" })));
    expect(result.problems).toEqual([]);
    expect(result.data).not.toBeNull();
  });

  // And for the one ADR-058's `kind` superseded: a 1.21 archive carries no
  // `kind` on its manifest's profile, which is exactly what an archive OF a
  // personal profile says — an optional-with-a-default, so again no era flag.
  it("accepts an older minor — a 1.21 archive still parses here, kind defaulting to personal", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.21.0" })));
    expect(result.problems).toEqual([]);
    expect(result.manifest?.profile.kind).toBe("personal");
  });

  // `1.43.0`: the nearest minor strictly ahead of this build's `1.42.0`.
  it("refuses a newer minor", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "1.43.0" })));
    expect(result.problems).toEqual([
      { severity: "error", code: "unsupported-schema-version", path: "manifest.json", detail: "1.43.0" },
    ]);
    expect(result.data).toBeNull();
  });

  it("refuses a newer major", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "2.0.0" })));
    expect(result.problems).toEqual([
      { severity: "error", code: "unsupported-schema-version", path: "manifest.json", detail: "2.0.0" },
    ]);
    expect(result.data).toBeNull();
  });

  it("refuses major 0", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "0.9.0" })));
    expect(result.problems).toEqual([
      { severity: "error", code: "unsupported-schema-version", path: "manifest.json", detail: "0.9.0" },
    ]);
    expect(result.data).toBeNull();
  });

  it("refuses a malformed version string", () => {
    const result = parseImportArchive(emptyInputWith(baseFiles({ schemaVersion: "abc" })));
    expect(result.problems).toEqual([
      { severity: "error", code: "unsupported-schema-version", path: "manifest.json", detail: "abc" },
    ]);
    expect(result.data).toBeNull();
  });
});

describe("parseImportArchive — warnings never withhold data", () => {
  it("returns data with several missing-blob warnings present", () => {
    const attachments = ["b", "c"].map((letter, index) => ({
      type: "note-attachment", id: `att${index}`, noteId: "n1", fileName: "x.png", mime: "image/png",
      sizeBytes: 5, sha256: letter.repeat(64), createdAt: "2026-07-01T00:00:00.000Z",
    }));
    const files = baseFiles({
      fileContents: { "data/notes.ndjson": ndjson([VALID_NOTE, ...attachments]) },
    });
    const result = parseImportArchive(emptyInputWith(files));

    expect(result.problems.map((p) => p.code)).toEqual(["missing-blob", "missing-blob"]);
    expect(result.problems.every((p) => p.severity === "warning")).toBe(true);
    expect(result.data).not.toBeNull();
    expect(result.data?.noteAttachments).toHaveLength(2);
  });
});

describe("parseImportArchive — checksum coverage", () => {
  it("refuses a data file the manifest declares no checksum for", () => {
    const files = baseFiles();
    const manifest = JSON.parse(files.get("manifest.json") ?? "{}") as { checksums: Record<string, string> };
    delete manifest.checksums["data/tasks.ndjson"];
    files.set("manifest.json", JSON.stringify(manifest));

    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toContainEqual({
      severity: "error", code: "checksum-mismatch", path: "data/tasks.ndjson", detail: "undeclared",
    });
    expect(result.data).toBeNull();
  });

  it("accepts an archive that declares fewer files than this build writes, as an older one would", () => {
    const files = baseFiles();
    const manifest = JSON.parse(files.get("manifest.json") ?? "{}") as { checksums: Record<string, string> };
    delete manifest.checksums["data/notes.ndjson"];
    files.set("manifest.json", JSON.stringify(manifest));
    files.delete("data/notes.ndjson");

    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toEqual([]);
    expect(result.data).not.toBeNull();
  });
});

describe("parseImportArchive — settings", () => {
  function withSettings(notifications: Record<string, unknown>): ImportArchiveInput {
    const files = baseFiles();
    const manifest = JSON.parse(files.get("manifest.json") ?? "{}") as { settings: Record<string, unknown> };
    manifest.settings = { flags: {}, notifications };
    files.set("manifest.json", JSON.stringify(manifest));
    return emptyInputWith(files);
  }

  it("refuses an enabled source outside migration 009's CHECK", () => {
    const result = parseImportArchive(
      withSettings({ quietFrom: null, quietTo: null, morningHour: "08:00", enabledSources: ["document", "nope"] }),
    );
    expect(result.problems).toEqual([
      {
        severity: "error", code: "invalid-manifest", path: "manifest.json",
        detail: "settings.notifications.enabledSources[1]",
      },
    ]);
  });

  it("refuses a morning hour that is not HH:MM", () => {
    const result = parseImportArchive(
      withSettings({ quietFrom: null, quietTo: null, morningHour: "8am", enabledSources: [] }),
    );
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-manifest", path: "manifest.json",
      detail: "settings.notifications.morningHour",
    });
  });

  it("refuses a half-set quiet-hours pair", () => {
    const result = parseImportArchive(
      withSettings({ quietFrom: "22:00", quietTo: null, morningHour: "08:00", enabledSources: [] }),
    );
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-manifest", path: "manifest.json",
      detail: "settings.notifications.quietTo",
    });
  });

  it("accepts a fully set quiet-hours pair", () => {
    const result = parseImportArchive(
      withSettings({ quietFrom: "22:00", quietTo: "07:00", morningHour: "08:00", enabledSources: ["exam"] }),
    );
    expect(result.problems).toEqual([]);
    expect(result.manifest?.settings.notifications.quietFrom).toBe("22:00");
  });

  /**
   * NTF-009 (`1.19.0`): optional-with-a-default, so absence is the pre-`1.19.0`
   * shape and reads as „10 min“ — while a key that IS there is validated
   * against migration 041's closed CHECK, in every era.
   */
  describe("the default snooze preset", () => {
    const base = { quietFrom: null, quietTo: null, morningHour: "08:00", enabledSources: [] };

    it("reads 10m when the key is absent — every pre-1.19.0 archive", () => {
      const result = parseImportArchive(withSettings({ ...base }));
      expect(result.problems).toEqual([]);
      expect(result.manifest?.settings.notifications.snoozeDefault).toBe("10m");
    });

    it("reads each of the four presets back", () => {
      for (const preset of ["10m", "1h", "tonight", "tomorrow-morning"]) {
        const result = parseImportArchive(withSettings({ ...base, snoozeDefault: preset }));
        expect(result.problems).toEqual([]);
        expect(result.manifest?.settings.notifications.snoozeDefault).toBe(preset);
      }
    });

    it("refuses a preset outside migration 041's CHECK", () => {
      const result = parseImportArchive(withSettings({ ...base, snoozeDefault: "30m" }));
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-manifest", path: "manifest.json",
        detail: "settings.notifications.snoozeDefault",
      });
    });

    it("refuses an explicit null — leniency covers absence only", () => {
      const result = parseImportArchive(withSettings({ ...base, snoozeDefault: null }));
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-manifest", path: "manifest.json",
        detail: "settings.notifications.snoozeDefault",
      });
    });
  });
});

describe("parseImportArchive — task templates (migration 027 / ADR-035)", () => {
  const VALID_PAYLOAD = {
    title: "Nedeljni pregled",
    description: null,
    priority: "high",
    dueOffsetDays: 7,
    reminderOffsets: [0, 1],
    recurrence: { freq: { kind: "weekly", interval: 1, days: [1] }, end: { kind: "never" } },
    tagNames: ["posao"],
    subtaskTitles: ["Inbox na nulu"],
  };

  const VALID_TEMPLATE = {
    type: "task-template", id: "ttpl1", profileId: "profile1", name: "Nedeljni pregled",
    payload: VALID_PAYLOAD,
    createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
  };

  function parseTasksFile(rows: readonly Record<string, unknown>[]) {
    return parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/tasks.ndjson": ndjson(rows) } })),
    );
  }

  /** A template whose payload is `VALID_PAYLOAD` with `patch` applied — the one variable each payload case below turns. */
  function withPayload(patch: Record<string, unknown>): Record<string, unknown> {
    return { ...VALID_TEMPLATE, payload: { ...VALID_PAYLOAD, ...patch } };
  }

  it("round-trips a template with every payload field set", () => {
    const result = parseTasksFile([VALID_TEMPLATE]);
    expect(result.problems).toEqual([]);
    expect(result.data?.taskTemplates).toEqual([
      {
        id: "ttpl1", profileId: "profile1", name: "Nedeljni pregled", payload: VALID_PAYLOAD,
        createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ]);
  });

  it("keeps a template that references nothing else in the archive — it points at no row by design", () => {
    const result = parseTasksFile([VALID_TEMPLATE]);
    expect(result.problems).toEqual([]);
    expect(result.data?.tasks).toEqual([]);
    expect(result.data?.taskTags).toEqual([]);
  });

  const BAD_ROWS: { name: string; row: Record<string, unknown>; detail: string }[] = [
    { name: "no id", row: { id: undefined }, detail: "id" },
    { name: "no profile", row: { profileId: undefined }, detail: "profileId" },
    { name: "an empty name", row: { name: "" }, detail: "name" },
    { name: "an untrimmed name", row: { name: "  Pregled  " }, detail: "name" },
    { name: "a name past the 80-character cap", row: { name: "x".repeat(81) }, detail: "name" },
    { name: "no payload at all", row: { payload: undefined }, detail: "payload" },
    { name: "a payload that is not an object", row: { payload: "{}" }, detail: "payload" },
    { name: "a malformed updatedAt", row: { updatedAt: "juče" }, detail: "updatedAt" },
  ];

  for (const { name, row, detail } of BAD_ROWS) {
    it(`refuses a task template with ${name}`, () => {
      const result = parseTasksFile([{ ...VALID_TEMPLATE, ...row }]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 1, detail,
      });
      expect(result.data).toBeNull();
    });
  }

  // Every payload field is revalidated here rather than trusted: it lives in a
  // JSON column no CHECK can reach, so this parser and `TaskTemplateStore`'s own
  // validator are the only two gates it ever passes.
  const BAD_PAYLOADS: { name: string; patch: Record<string, unknown>; detail: string }[] = [
    { name: "an empty title", patch: { title: "" }, detail: "payload.title" },
    { name: "an untrimmed title", patch: { title: " x " }, detail: "payload.title" },
    { name: "a priority outside the closed set", patch: { priority: "urgent" }, detail: "payload.priority" },
    { name: "a negative dueOffsetDays", patch: { dueOffsetDays: -1 }, detail: "payload.dueOffsetDays" },
    { name: "a dueOffsetDays past a year", patch: { dueOffsetDays: 366 }, detail: "payload.dueOffsetDays" },
    { name: "a fractional dueOffsetDays", patch: { dueOffsetDays: 1.5 }, detail: "payload.dueOffsetDays" },
    { name: "a repeated reminder lead time", patch: { reminderOffsets: [1, 1] }, detail: "payload.reminderOffsets" },
    { name: "a reminder lead time past a year", patch: { reminderOffsets: [366] }, detail: "payload.reminderOffsets[0]" },
    { name: "a recurrence rule the engine rejects", patch: { recurrence: { freq: { kind: "daily", interval: 0 }, end: { kind: "never" } } }, detail: "payload.recurrence" },
    { name: "an empty tag name", patch: { tagNames: [""] }, detail: "payload.tagNames[0]" },
    { name: "an over-long tag name", patch: { tagNames: ["x".repeat(51)] }, detail: "payload.tagNames[0]" },
    { name: "a repeated tag name", patch: { tagNames: ["posao", "posao"] }, detail: "payload.tagNames" },
    { name: "more than 20 tags", patch: { tagNames: Array.from({ length: 21 }, (_, i) => `t${i}`) }, detail: "payload.tagNames" },
    { name: "an empty subtask title", patch: { subtaskTitles: [""] }, detail: "payload.subtaskTitles[0]" },
    { name: "more than 30 subtasks", patch: { subtaskTitles: Array.from({ length: 31 }, (_, i) => `s${i}`) }, detail: "payload.subtaskTitles" },
    { name: "reminders but no dueOffsetDays to count back from", patch: { dueOffsetDays: null, recurrence: null }, detail: "payload.dueOffsetDays" },
    { name: "a rule but no dueOffsetDays to phase from", patch: { dueOffsetDays: null, reminderOffsets: [] }, detail: "payload.dueOffsetDays" },
  ];

  for (const { name, patch, detail } of BAD_PAYLOADS) {
    it(`refuses a task template payload with ${name}`, () => {
      const result = parseTasksFile([withPayload(patch)]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 1, detail,
      });
      expect(result.data).toBeNull();
    });
  }

  // Two identical chores are two chores, unlike two identical labels — so the
  // uniqueness rule applies to `tagNames` and deliberately not here.
  it("accepts two subtasks sharing a title", () => {
    const result = parseTasksFile([withPayload({ subtaskTitles: ["Pozovi", "Pozovi"] })]);
    expect(result.problems).toEqual([]);
    expect(result.data?.taskTemplates[0]?.payload.subtaskTitles).toEqual(["Pozovi", "Pozovi"]);
  });

  it("accepts a bare payload — a title and nothing else", () => {
    const result = parseTasksFile([
      withPayload({
        description: null, priority: "none", dueOffsetDays: null, reminderOffsets: [],
        recurrence: null, tagNames: [], subtaskTitles: [],
      }),
    ]);
    expect(result.problems).toEqual([]);
    expect(result.data?.taskTemplates[0]?.payload.dueOffsetDays).toBeNull();
  });

  // `0` is a real due date — "due the day it is applied" — which is exactly why
  // capturing a past due date clamps to 0 rather than dropping it to null.
  it("accepts a dueOffsetDays of 0 as the anchor a ladder and a rule need", () => {
    const result = parseTasksFile([withPayload({ dueOffsetDays: 0 })]);
    expect(result.problems).toEqual([]);
    expect(result.data?.taskTemplates[0]?.payload.dueOffsetDays).toBe(0);
  });

  it("refuses two templates sharing an id", () => {
    const result = parseTasksFile([VALID_TEMPLATE, { ...VALID_TEMPLATE, name: "Drugi" }]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "duplicate-id", path: "data/tasks.ndjson", line: 2, detail: "ttpl1",
    });
    expect(result.data).toBeNull();
  });

  it("refuses a task-template record filed in the notes file", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/notes.ndjson": ndjson([VALID_TEMPLATE]) } })),
    );
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/notes.ndjson", line: 1, detail: "type",
    });
    expect(result.data).toBeNull();
  });
});

describe("parseImportArchive — task dependencies (migration 029 / ADR-037)", () => {
  const TASK_A = { ...VALID_TASK, id: "ta" };
  const TASK_B = { ...VALID_TASK, id: "tb" };
  const TASK_C = { ...VALID_TASK, id: "tc" };
  const EDGE_AB = { type: "task-dependency", blockerId: "ta", blockedId: "tb" };

  /** Parses a `data/tasks.ndjson` built from `rows` verbatim (the task-tag suite's own helper). */
  function parseTasksFile(rows: readonly Record<string, unknown>[]) {
    return parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/tasks.ndjson": ndjson(rows) } })),
    );
  }

  it("round-trips one edge between two tasks", () => {
    const result = parseTasksFile([VALID_TASK_LIST, TASK_A, TASK_B, EDGE_AB]);
    expect(result.problems).toEqual([]);
    expect(result.data?.taskDependencies).toEqual([{ blockerId: "ta", blockedId: "tb" }]);
  });

  const BAD_EDGES: { name: string; row: Record<string, unknown>; detail: string }[] = [
    { name: "no blocker", row: { blockerId: undefined }, detail: "blockerId" },
    { name: "an empty blocker", row: { blockerId: "" }, detail: "blockerId" },
    { name: "no blocked task", row: { blockedId: undefined }, detail: "blockedId" },
    { name: "an empty blocked id", row: { blockedId: "" }, detail: "blockedId" },
    { name: "a non-string end", row: { blockerId: 7 }, detail: "blockerId" },
  ];

  for (const { name, row, detail } of BAD_EDGES) {
    it(`refuses a dependency with ${name}`, () => {
      const result = parseTasksFile([VALID_TASK_LIST, TASK_A, TASK_B, { ...EDGE_AB, ...row }]);
      expect(result.problems).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 4, detail,
      });
      expect(result.data).toBeNull();
    });
  }

  // A self-edge needs no graph to see, so it is `invalid-record` naming a field
  // rather than the whole-file `reference-cycle` below.
  it("refuses a task that blocks itself, as invalid-record", () => {
    const result = parseTasksFile([
      VALID_TASK_LIST, TASK_A, { ...EDGE_AB, blockerId: "ta", blockedId: "ta" },
    ]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/tasks.ndjson", line: 3, detail: "blockedId",
    });
    expect(result.data).toBeNull();
  });

  it("refuses the same ordered pair twice, keyed by the pair", () => {
    const result = parseTasksFile([VALID_TASK_LIST, TASK_A, TASK_B, EDGE_AB, EDGE_AB]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "duplicate-id", path: "data/tasks.ndjson", line: 5,
      detail: "blockerId=ta,blockedId=tb",
    });
    expect(result.data).toBeNull();
  });

  it("a restore leaves out an edge whose task the archive lacks, on either end", () => {
    const missingBlocker = parseTasksFile([
      VALID_TASK_LIST, TASK_B, { ...EDGE_AB, blockerId: "ghost" },
    ]);
    expect(missingBlocker.problems).toContainEqual({
      severity: "warning", code: "unknown-reference", path: "data/tasks.ndjson", line: 3,
      detail: "blockerId=ghost",
    });

    const missingBlocked = parseTasksFile([
      VALID_TASK_LIST, TASK_A, { ...EDGE_AB, blockedId: "ghost" },
    ]);
    expect(missingBlocked.problems).toContainEqual({
      severity: "warning", code: "unknown-reference", path: "data/tasks.ndjson", line: 3,
      detail: "blockedId=ghost",
    });
    expect(settledOf(missingBlocked)).toEqual([["task-dependency", "left out", null]]);
  });

  // The store's acyclicity invariant, restated: an archive is the one way an
  // edge reaches the table without passing through `addDependency`.
  it("refuses a two-edge loop, naming the record that closes it", () => {
    const result = parseTasksFile([
      VALID_TASK_LIST, TASK_A, TASK_B, EDGE_AB, { ...EDGE_AB, blockerId: "tb", blockedId: "ta" },
    ]);
    expect(result.problems).toContainEqual({
      severity: "error", code: "reference-cycle", path: "data/tasks.ndjson", line: 5,
      detail: "blockerId=tb,blockedId=ta",
    });
    expect(result.data).toBeNull();
  });

  it("refuses a three-edge loop", () => {
    const result = parseTasksFile([
      VALID_TASK_LIST, TASK_A, TASK_B, TASK_C,
      EDGE_AB,
      { ...EDGE_AB, blockerId: "tb", blockedId: "tc" },
      { ...EDGE_AB, blockerId: "tc", blockedId: "ta" },
    ]);
    const cycle = result.problems.find((problem) => problem.code === "reference-cycle");
    expect(cycle).toMatchObject({ severity: "error", path: "data/tasks.ndjson" });
    expect(result.data).toBeNull();
  });

  it("reports a loop exactly once, not once per edge on it", () => {
    const result = parseTasksFile([
      VALID_TASK_LIST, TASK_A, TASK_B, TASK_C,
      EDGE_AB,
      { ...EDGE_AB, blockerId: "tb", blockedId: "tc" },
      { ...EDGE_AB, blockerId: "tc", blockedId: "ta" },
    ]);
    expect(result.problems.filter((problem) => problem.code === "reference-cycle")).toHaveLength(1);
  });

  // A diamond is two paths to one task, not a loop — refusing it would forbid
  // the ordinary "these two both have to finish first" shape.
  it("accepts a diamond, and a task blocking several at once", () => {
    const taskD = { ...VALID_TASK, id: "td" };
    const result = parseTasksFile([
      VALID_TASK_LIST, TASK_A, TASK_B, TASK_C, taskD,
      EDGE_AB,
      { ...EDGE_AB, blockerId: "ta", blockedId: "tc" },
      { ...EDGE_AB, blockerId: "tb", blockedId: "td" },
      { ...EDGE_AB, blockerId: "tc", blockedId: "td" },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.data?.taskDependencies).toHaveLength(4);
  });

  it("keeps the direction: the reverse pair alone is a different, valid edge", () => {
    const result = parseTasksFile([
      VALID_TASK_LIST, TASK_A, TASK_B, { ...EDGE_AB, blockerId: "tb", blockedId: "ta" },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.data?.taskDependencies).toEqual([{ blockerId: "tb", blockedId: "ta" }]);
  });

  it("refuses a task-dependency record filed in the notes file", () => {
    const result = parseImportArchive(
      emptyInputWith(baseFiles({ fileContents: { "data/notes.ndjson": ndjson([EDGE_AB]) } })),
    );
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/notes.ndjson", line: 1, detail: "type",
    });
    expect(result.data).toBeNull();
  });
});

// --- ADR-043 section 1: salvage is a parser MODE ----------------------------

/** The salvage-mode twin of `emptyInputWith` — same fixtures, `mode: "import"`. */
function importInputWith(files: Map<string, string>, extra: Partial<ImportArchiveInput> = {}): ImportArchiveInput {
  return { files, ydocs: new Map(), blobNames: new Set(), hash: sha256, mode: "import", ...extra };
}

const SALVAGE_NOTE_FOLDER = {
  type: "note-folder", id: "f1", profileId: "profile1", parentId: null, name: "Fakultet",
  color: null, defaultTemplateId: null, isCaptureDefault: false, defaultView: "list",
  createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
};

const VALID_NOTE_TAG = {
  type: "note-tag", id: "ntag1", profileId: "profile1", name: "ideja",
  createdAt: "2026-07-01T00:00:00.000Z",
};

const VALID_NOTE_ATTACHMENT = {
  type: "note-attachment", id: "att1", noteId: "n1", fileName: "slika.png", mime: "image/png",
  sizeBytes: 10, sha256: "a".repeat(64), createdAt: "2026-07-01T00:00:00.000Z",
};

const VALID_NOTE_VERSION = {
  type: "note-version", noteId: "n1", coveredSeq: 3, title: "Beleška",
  createdAt: "2026-07-01T00:00:00.000Z",
};

const VALID_EXAM = {
  type: "exam", id: "ex1", profileId: "profile1", subjectId: "s1", examType: "pismeni",
  examDate: "2026-09-01", scope: null, createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const VALID_PLAN = {
  type: "plan", id: "pl1", profileId: "profile1", examId: "ex1", dailyMinutes: 60,
  startDate: "2026-08-01", examWeekBoost: false, createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const VALID_BLOCK = {
  type: "block", id: "bl1", planId: "pl1", profileId: "profile1", blockDate: "2026-08-02",
  minutes: 60, status: "planned", createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const VALID_REVIEW = {
  type: "review", id: "rv1", profileId: "profile1", cardId: "c1", rating: 3, state: 1,
  due: "2026-01-03T00:00:00.000Z", stability: 1, difficulty: 2, elapsedDays: 0,
  lastElapsedDays: 0, scheduledDays: 1, learningSteps: 0, review: "2026-01-02T00:00:00.000Z",
  createdAt: "2026-01-02T00:00:00.000Z",
};

const VALID_FOCUS_SESSION = {
  type: "focus-session", id: "fs1", profileId: "profile1", subjectId: "s1",
  startedAt: "2026-01-02T09:00:00.000Z", endedAt: "2026-01-02T10:00:00.000Z",
  createdAt: "2026-01-02T10:00:00.000Z", updatedAt: "2026-01-02T10:00:00.000Z",
};

describe("parseImportArchive — import mode: archive-level problems stay hard errors", () => {
  it("refuses a missing manifest exactly as restore does", () => {
    const result = parseImportArchive(importInputWith(new Map()));
    expect(result.problems).toEqual([{ severity: "error", code: "missing-manifest", path: "manifest.json" }]);
    expect(result.data).toBeNull();
    expect(result.dropped).toEqual([]);
  });

  it("refuses an unparseable manifest", () => {
    const files = baseFiles();
    files.set("manifest.json", "{ not json");
    const result = parseImportArchive(importInputWith(files));
    expect(result.problems).toEqual([{ severity: "error", code: "invalid-manifest", path: "manifest.json" }]);
    expect(result.data).toBeNull();
  });

  it("refuses an unsupported schema version", () => {
    const result = parseImportArchive(importInputWith(baseFiles({ schemaVersion: "2.0.0" })));
    expect(result.problems).toEqual([
      { severity: "error", code: "unsupported-schema-version", path: "manifest.json", detail: "2.0.0" },
    ]);
    expect(result.data).toBeNull();
  });

  it("refuses a checksum mismatch", () => {
    const files = baseFiles();
    files.set("data/tasks.ndjson", ndjson([VALID_TASK_LIST]));
    const result = parseImportArchive(importInputWith(files));
    expect(result.problems).toContainEqual({
      severity: "error", code: "checksum-mismatch", path: "data/tasks.ndjson",
    });
    expect(result.data).toBeNull();
  });

  it("refuses a missing data file", () => {
    const files = baseFiles();
    files.delete("data/study.ndjson");
    const result = parseImportArchive(importInputWith(files));
    expect(result.problems).toContainEqual({
      severity: "error", code: "missing-data-file", path: "data/study.ndjson",
    });
    expect(result.data).toBeNull();
  });

  it("refuses a malformed NDJSON line — a corrupt container is not something to guess at", () => {
    const content = `${JSON.stringify(VALID_TASK_LIST)}\n{ broken\n`;
    const files = baseFiles({ fileContents: { "data/tasks.ndjson": content } });
    const result = parseImportArchive(importInputWith(files));
    expect(result.problems).toEqual([
      { severity: "error", code: "invalid-json", path: "data/tasks.ndjson", line: 2 },
    ]);
    expect(result.data).toBeNull();
    expect(result.dropped).toEqual([]);
  });
});

describe("parseImportArchive — import mode: a bad row is dropped, not fatal", () => {
  it("demotes invalid-record to a warning, drops the row, and keeps the good ones", () => {
    const broken = { ...VALID_TASK, id: "t2", status: "nonsense" };
    const files = baseFiles({ fileContents: { "data/tasks.ndjson": tasksFile([VALID_TASK, broken]) } });

    const result = parseImportArchive(importInputWith(files));

    expect(result.problems).toEqual([
      { severity: "warning", code: "invalid-record", path: "data/tasks.ndjson", line: 3, detail: "status" },
    ]);
    expect(result.data?.tasks.map((row) => row.id)).toEqual(["t1"]);
    expect(result.dropped).toEqual([
      { module: "tasks", type: "task", reason: "invalid-record", detail: "status" },
    ]);
  });

  it("demotes an unknown record type, naming the raw string and no known type", () => {
    const files = baseFiles({
      fileContents: { "data/tasks.ndjson": tasksFile([{ type: "gadget", id: "g1" }]) },
    });

    const result = parseImportArchive(importInputWith(files));

    expect(result.problems).toEqual([
      { severity: "warning", code: "unknown-record-type", path: "data/tasks.ndjson", line: 2, detail: "gadget" },
    ]);
    expect(result.dropped).toEqual([
      { module: "tasks", type: null, reason: "unknown-record-type", detail: "gadget" },
    ]);
    expect(result.data).not.toBeNull();
  });

  it("demotes a known type sitting in the wrong data file", () => {
    const files = baseFiles({ fileContents: { "data/calendar.ndjson": ndjson([VALID_SUBJECT]) } });

    const result = parseImportArchive(importInputWith(files));

    expect(result.problems).toEqual([
      { severity: "warning", code: "invalid-record", path: "data/calendar.ndjson", line: 1, detail: "type" },
    ]);
    expect(result.dropped).toEqual([
      { module: "calendar", type: "subject", reason: "invalid-record", detail: "type" },
    ]);
    expect(result.data?.subjects).toEqual([]);
  });

  it("drops the SECOND occurrence of a duplicate id and keeps the first", () => {
    const first = { ...VALID_EVENT, title: "Prvi" };
    const second = { ...VALID_EVENT, title: "Drugi" };
    const files = baseFiles({ fileContents: { "data/calendar.ndjson": ndjson([first, second]) } });

    const result = parseImportArchive(importInputWith(files));

    expect(result.problems).toEqual([
      { severity: "warning", code: "duplicate-id", path: "data/calendar.ndjson", line: 2, detail: "e1" },
    ]);
    expect(result.data?.events.map((row) => row.title)).toEqual(["Prvi"]);
    expect(result.dropped).toEqual([
      { module: "calendar", type: "event", reason: "duplicate-id", detail: "e1" },
    ]);
  });

  it("drops the second occurrence of a duplicate JOIN row, keyed on its composite identity", () => {
    const link = { type: "note-tag-link", noteId: "n1", tagId: "ntag1" };
    const files = baseFiles({
      fileContents: { "data/notes.ndjson": ndjson([VALID_NOTE_TAG, VALID_NOTE, link, link]) },
    });

    const result = parseImportArchive(importInputWith(files));

    expect(result.dropped).toEqual([
      { module: "notes", type: "note-tag-link", reason: "duplicate-id", detail: "noteId=n1,tagId=ntag1" },
    ]);
    expect(result.data?.noteTagLinks).toHaveLength(1);
  });

  it("names every drop in problems as well — salvage never becomes silence", () => {
    const files = baseFiles({
      fileContents: {
        "data/tasks.ndjson": tasksFile([{ ...VALID_TASK, id: "t2", priority: "urgent" }]),
        "data/calendar.ndjson": ndjson([{ ...VALID_PERSON, month: 13 }]),
      },
    });

    const result = parseImportArchive(importInputWith(files));

    expect(result.dropped).toHaveLength(2);
    expect(result.problems).toHaveLength(2);
    expect(result.problems.every((p) => p.severity === "warning")).toBe(true);
    expect(result.data).not.toBeNull();
  });
});

describe("parseImportArchive — import mode: drops cascade along references", () => {
  it("a dropped list leaves its tasks in the Inbox rule's null placement", () => {
    const list = { ...VALID_TASK_LIST, id: "tl-bad", isInbox: false, name: "Posao", defaultView: "gantt" };
    const section = {
      type: "task-section", id: "sec1", listId: "tl-bad", name: "U toku", rank: FIRST_RANK,
      createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
    };
    const task = { ...VALID_TASK, id: "t9", listId: "tl-bad", sectionId: "sec1" };
    const files = baseFiles({ fileContents: { "data/tasks.ndjson": ndjson([list, section, task]) } });

    const result = parseImportArchive(importInputWith(files));

    // The list's `defaultView` is outside migration 022's CHECK, so the list
    // itself drops; its section drops with it; the task survives, unplaced.
    expect(result.data?.taskLists).toEqual([]);
    expect(result.data?.taskSections).toEqual([]);
    expect(result.data?.tasks).toHaveLength(1);
    expect(result.data?.tasks[0]?.listId).toBeNull();
    expect(result.data?.tasks[0]?.sectionId).toBeNull();
    expect(result.dropped.map((drop) => `${drop.type ?? "?"}:${drop.reason}`)).toEqual([
      "task-list:invalid-record",
      "task:unknown-reference",
      "task-section:unknown-reference",
    ]);
  });

  it("a dropped deck takes its cards, and the cards take their review log", () => {
    const deck = { ...VALID_DECK, name: "" };
    const files = baseFiles({
      fileContents: {
        "data/study.ndjson": ndjson([VALID_SUBJECT, deck, VALID_CARD, VALID_REVIEW]),
      },
    });

    const result = parseImportArchive(importInputWith(files));

    expect(result.data?.subjects).toHaveLength(1);
    expect(result.data?.decks).toEqual([]);
    expect(result.data?.cards).toEqual([]);
    expect(result.data?.reviewLog).toEqual([]);
    expect(result.dropped.map((drop) => drop.type)).toEqual(["deck", "card", "review"]);
  });

  it("a dropped subject cascades all the way to a study block", () => {
    const subject = { ...VALID_SUBJECT, color: "neon" };
    const files = baseFiles({
      fileContents: {
        "data/study.ndjson": ndjson([subject, VALID_EXAM, VALID_PLAN, VALID_BLOCK, VALID_FOCUS_SESSION]),
      },
    });

    const result = parseImportArchive(importInputWith(files));

    expect(result.data?.subjects).toEqual([]);
    expect(result.data?.exams).toEqual([]);
    expect(result.data?.plans).toEqual([]);
    expect(result.data?.blocks).toEqual([]);
    expect(result.data?.focusSessions).toEqual([]);
    expect(new Set(result.dropped.map((drop) => drop.type))).toEqual(
      new Set(["subject", "exam", "plan", "block", "focus-session"]),
    );
  });

  it("a dropped note takes its attachments, versions, tag links and derived cards", () => {
    const note = { ...VALID_NOTE, pinned: "yes" };
    const link = { type: "note-tag-link", noteId: "n1", tagId: "ntag1" };
    const derived = { ...VALID_CARD, sourceNoteId: "n1", sourceBlockKey: "b1" };
    const files = baseFiles({
      fileContents: {
        "data/notes.ndjson": ndjson([VALID_NOTE_TAG, note, link, VALID_NOTE_ATTACHMENT, VALID_NOTE_VERSION]),
        "data/study.ndjson": ndjson([VALID_SUBJECT, VALID_DECK, derived]),
      },
    });

    const result = parseImportArchive(
      importInputWith(files, {
        ydocs: new Map([["data/note-versions/n1/3.ydoc", docSnapshot("verzija")]]),
        blobNames: new Set(["a".repeat(64)]),
      }),
    );

    expect(result.data?.notes).toEqual([]);
    expect(result.data?.noteAttachments).toEqual([]);
    expect(result.data?.noteVersions).toEqual([]);
    expect(result.data?.noteTagLinks).toEqual([]);
    expect(result.data?.cards).toEqual([]);
    // The tag itself is not a dependent of the note and stays.
    expect(result.data?.noteTags).toHaveLength(1);
  });

  it("a dropped parent task takes its subtree", () => {
    const parent = { ...VALID_TASK, id: "tp", title: "" };
    const child = { ...VALID_TASK, id: "tc", parentId: "tp" };
    const grandchild = { ...VALID_TASK, id: "tg", parentId: "tc" };
    const files = baseFiles({
      fileContents: { "data/tasks.ndjson": tasksFile([parent, child, grandchild]) },
    });

    const result = parseImportArchive(importInputWith(files));

    expect(result.data?.tasks).toEqual([]);
    expect(result.dropped.map((drop) => drop.detail)).toEqual(["title", "parentId=tp", "parentId=tc"]);
  });

  it("a note whose folder dropped keeps its body and lands at the root", () => {
    const folder = { ...SALVAGE_NOTE_FOLDER, color: "neon" };
    const note = { ...VALID_NOTE, folderId: "f1" };
    const files = baseFiles({ fileContents: { "data/notes.ndjson": ndjson([folder, note]) } });

    const result = parseImportArchive(importInputWith(files));

    expect(result.data?.noteFolders).toEqual([]);
    expect(result.data?.notes).toHaveLength(1);
    expect(result.data?.notes[0]?.folderId).toBeNull();
  });

  it("a note whose card deck dropped keeps its body and stops generating cards", () => {
    const deck = { ...VALID_DECK, name: "" };
    const note = { ...VALID_NOTE, cardDeckId: "dk1" };
    const files = baseFiles({
      fileContents: {
        "data/study.ndjson": ndjson([VALID_SUBJECT, deck]),
        "data/notes.ndjson": ndjson([note]),
      },
    });

    const result = parseImportArchive(importInputWith(files));

    expect(result.data?.notes).toHaveLength(1);
    expect(result.data?.notes[0]?.cardDeckId).toBeNull();
  });

  it("a task pointing at a section of some OTHER list falls to the list body", () => {
    const other = { ...VALID_TASK_LIST, id: "tl2", isInbox: false, name: "Drugi" };
    const section = {
      type: "task-section", id: "sec1", listId: "tl2", name: "U toku", rank: FIRST_RANK,
      createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
    };
    const task = { ...VALID_TASK, listId: "tl1", sectionId: "sec1" };
    const files = baseFiles({
      fileContents: { "data/tasks.ndjson": ndjson([VALID_TASK_LIST, other, section, task]) },
    });

    const result = parseImportArchive(importInputWith(files));

    expect(result.data?.tasks).toHaveLength(1);
    expect(result.data?.tasks[0]?.listId).toBe("tl1");
    expect(result.data?.tasks[0]?.sectionId).toBeNull();
  });

  it("breaks a parent cycle by dropping the row it closes on, then cascades", () => {
    const a = { ...SALVAGE_NOTE_FOLDER, id: "fa", parentId: "fb" };
    const b = { ...SALVAGE_NOTE_FOLDER, id: "fb", parentId: "fa" };
    const files = baseFiles({ fileContents: { "data/notes.ndjson": ndjson([a, b]) } });

    const result = parseImportArchive(importInputWith(files));

    expect(result.data?.noteFolders).toEqual([]);
    expect(result.dropped.map((drop) => drop.reason)).toEqual(["reference-cycle", "unknown-reference"]);
    expect(result.problems.every((p) => p.severity === "warning")).toBe(true);
  });

  it("a dangling reference to a row that was never in the archive at all still drops the referrer", () => {
    const files = baseFiles({
      fileContents: { "data/study.ndjson": ndjson([VALID_SUBJECT, VALID_DECK, VALID_CARD, VALID_REVIEW]) },
    });
    // Same archive, minus the deck: the card and its review have nothing to hang off.
    const withoutDeck = baseFiles({
      fileContents: { "data/study.ndjson": ndjson([VALID_SUBJECT, VALID_CARD, VALID_REVIEW]) },
    });

    expect(parseImportArchive(importInputWith(files)).data?.cards).toHaveLength(1);
    const result = parseImportArchive(importInputWith(withoutDeck));
    expect(result.data?.cards).toEqual([]);
    expect(result.data?.reviewLog).toEqual([]);
  });
});

describe("parseImportArchive — import mode: Yjs state", () => {
  it("keeps a note whose state will not decode, and says so", () => {
    const files = baseFiles({ fileContents: { "data/notes.ndjson": ndjson([VALID_NOTE]) } });
    const result = parseImportArchive(
      importInputWith(files, { ydocs: new Map([["data/notes/n1.ydoc", new Uint8Array([9, 9, 9])]]) }),
    );

    expect(result.problems).toEqual([
      { severity: "warning", code: "invalid-ydoc", path: "data/notes/n1.ydoc" },
    ]);
    expect(result.data?.notes).toHaveLength(1);
    expect(result.data?.notes[0]?.snapshot).toBeNull();
    // The ROW survived, so nothing was dropped.
    expect(result.dropped).toEqual([]);
  });

  it("drops a note version whose state is missing, and keeps its note", () => {
    const files = baseFiles({
      fileContents: { "data/notes.ndjson": ndjson([VALID_NOTE, VALID_NOTE_VERSION]) },
    });

    const result = parseImportArchive(importInputWith(files));

    expect(result.problems).toEqual([
      { severity: "warning", code: "missing-ydoc", path: "data/note-versions/n1/3.ydoc" },
    ]);
    expect(result.data?.notes).toHaveLength(1);
    expect(result.data?.noteVersions).toEqual([]);
    expect(result.dropped).toEqual([
      {
        module: "notes", type: "note-version", reason: "missing-ydoc",
        detail: "data/note-versions/n1/3.ydoc",
      },
    ]);
  });

  it("carries a surviving note's and version's state through untouched", () => {
    const noteState = docSnapshot("telo");
    const versionState = docSnapshot("verzija");
    const files = baseFiles({
      fileContents: { "data/notes.ndjson": ndjson([VALID_NOTE, VALID_NOTE_VERSION]) },
    });

    const result = parseImportArchive(
      importInputWith(files, {
        ydocs: new Map([
          ["data/notes/n1.ydoc", noteState],
          ["data/note-versions/n1/3.ydoc", versionState],
        ]),
      }),
    );

    expect(result.problems).toEqual([]);
    expect(result.data?.notes[0]?.snapshot).toBe(noteState);
    expect(result.data?.noteVersions[0]?.snapshot).toBe(versionState);
  });
});

describe("parseImportArchive — a restore settles what outlived its parent", () => {
  const T = "2026-07-01T00:00:00.000Z";
  const ACCOUNT = {
    type: "fin-account", id: "fa1", profileId: "profile1", name: "Tekući", kind: "current",
    currency: "RSD", openingBalance: 0, archived: false, createdAt: T, updatedAt: T,
  };
  const TRANSFER = {
    type: "fin-transaction", id: "ftx1", profileId: "profile1", accountId: "fa1", counterAccountId: "nema",
    categoryId: null, date: "2026-07-02", amount: -1250, payee: null, note: null, createdAt: T, updatedAt: T,
  };
  const restoreOf = (path: string, rows: readonly Record<string, unknown>[]) =>
    parseImportArchive(emptyInputWith(baseFiles({ fileContents: { [path]: ndjson(rows) } })));

  // An account's balance is the sum of `amount` where it is `accountId`, less the
  // sum where it is `counterAccountId`. Both halves have to come out the same.
  it("keeps the balance of the account a transfer still has, from either side", () => {
    const out = restoreOf("data/finance.ndjson", [ACCOUNT, TRANSFER]);
    expect(out.data?.finTransactions).toMatchObject([{ accountId: "fa1", counterAccountId: null, amount: -1250 }]);

    const into = restoreOf("data/finance.ndjson", [
      ACCOUNT, { ...TRANSFER, accountId: "nema", counterAccountId: "fa1" },
    ]);
    expect(into.data?.finTransactions).toMatchObject([{ accountId: "fa1", counterAccountId: null, amount: 1250 }]);
  });

  // The key names a line of the deleted account's own statement, and the ledger
  // takes one key once per account: the account that is left may hold it already.
  it("takes the statement key off a transfer it turns round, and only off that one", () => {
    const line = { ...TRANSFER, counterAccountId: null, importKey: "[1]" };
    const result = restoreOf("data/finance.ndjson", [
      ACCOUNT, line, { ...TRANSFER, id: "ftx2", accountId: "nema", counterAccountId: "fa1", importKey: "[1]" },
    ]);
    expect(result.data?.finTransactions.map(({ id, accountId, importKey }) => [id, accountId, importKey])).toEqual([
      ["ftx1", "fa1", "[1]"], ["ftx2", "fa1", null],
    ]);
  });

  it("leaves out a transfer whose two accounts are both missing, and counts it once", () => {
    const result = restoreOf("data/finance.ndjson", [
      ACCOUNT, { ...TRANSFER, accountId: "nema", counterAccountId: "nema-ni-ovog" },
    ]);
    expect(result.data?.finTransactions).toEqual([]);
    expect(settledOf(result)).toEqual([["fin-transaction", "left out", "2026-07-02"]]);
  });

  it("follows the chain down: a card without its deck takes its reviews", () => {
    const result = restoreOf("data/study.ndjson", [VALID_CARD, VALID_REVIEW]);
    expect(result.problems.map(({ severity }) => severity)).toEqual(["warning", "warning"]);
    expect(result.data).toMatchObject({ cards: [], reviewLog: [] });
    expect(result.settled.map(({ type, kept }) => [type, kept])).toEqual([["card", false], ["review", false]]);
  });

  // The cards of a deleted subject stay in the daily review, and its exams in the
  // calendar, so a backup that lost the subject must not lose them with it.
  it("gives the decks and the exams of a missing subject one archived subject, named after a deck", () => {
    const result = restoreOf("data/study.ndjson", [
      VALID_EXAM, VALID_DECK, { ...VALID_DECK, id: "d2", name: "Drugi špil" }, VALID_CARD, VALID_REVIEW,
    ]);
    expect(result.data?.subjects).toEqual([
      {
        id: VALID_DECK.subjectId, profileId: VALID_DECK.profileId, name: VALID_DECK.name, color: "jade",
        semester: null, archived: true, createdAt: VALID_DECK.createdAt, updatedAt: VALID_DECK.updatedAt,
      },
    ]);
    expect(result.data).toMatchObject({
      exams: [{ id: VALID_EXAM.id }], decks: [{ id: VALID_DECK.id }, { id: "d2" }],
      cards: [{ id: VALID_CARD.id }], reviewLog: [{ id: VALID_REVIEW.id }],
    });
    expect(settledOf(result)).toEqual([
      ["deck", "kept", VALID_DECK.name], ["deck", "kept", "Drugi špil"], ["exam", "kept", VALID_EXAM.examDate],
    ]);

    const exam = restoreOf("data/study.ndjson", [{ ...VALID_EXAM, scope: "Integrali" }]);
    expect(exam.data?.subjects).toMatchObject([{ name: "Integrali", archived: true }]);
  });

  it("keeps the time of a focus session whose subject is missing", () => {
    const result = restoreOf("data/study.ndjson", [VALID_FOCUS_SESSION]);
    expect(result.data?.focusSessions).toMatchObject([{ subjectId: null, startedAt: VALID_FOCUS_SESSION.startedAt }]);
  });

  it("still refuses what no store ever leaves behind: a loop, a duplicate, a bad field", () => {
    for (const rows of [
      [{ ...VALID_TASK, id: "a", parentId: "b" }, { ...VALID_TASK, id: "b", parentId: "a" }],
      [VALID_TASK, VALID_TASK],
      [{ ...VALID_TASK, status: "nonsense" }],
    ]) {
      expect(restoreOf("data/tasks.ndjson", rows).data).toBeNull();
    }
  });

  it("reads an empty side of a card, and a payee cut at a space, as what they are", () => {
    for (const side of ["front", "back"] as const) {
      const study = restoreOf("data/study.ndjson", [VALID_SUBJECT, VALID_DECK, { ...VALID_CARD, [side]: "" }]);
      expect(study.problems).toEqual([]);
      expect(study.data?.cards[0]?.[side]).toBe("");
    }

    const finance = restoreOf("data/finance.ndjson", [
      ACCOUNT, { ...TRANSFER, counterAccountId: null, payee: "PRODAVNICA BROJ ", note: "racun " },
    ]);
    expect(finance.problems).toEqual([]);
    expect(finance.data?.finTransactions).toMatchObject([{ payee: "PRODAVNICA BROJ", note: "racun" }]);
  });
});

describe("settleProfileReferences", () => {
  it("answers the very same value when every reference resolves", () => {
    const data = richProfileData();
    expect(settleProfileReferences(data)).toBe(data);
  });

  // Takes each parent away in turn: whatever pointed at it, the archive written
  // from the rest reads back without a single problem, in the strict mode.
  it("leaves nothing a restore would have to settle, whichever row is missing", () => {
    const whole = richProfileData();
    const collections = Object.entries(whole).filter(
      (entry): entry is [string, { id: string; isInbox?: boolean }[]] => Array.isArray(entry[1]) && entry[1].length > 0,
    );
    expect(collections.length).toBeGreaterThan(20);
    for (const [name, rows] of collections) {
      for (let index = 0; index < rows.length; index += 1) {
        // Every profile has its Inbox, and nothing can delete it.
        if (rows[index]?.isInbox === true) continue;
        const data = settleProfileReferences({ ...whole, [name]: rows.filter((_, at) => at !== index) } as ProfileData);
        const archive = buildExportArchive({ ...emptyExportInput(), data });
        const result = parseImportArchive(toImportInput(archive));
        expect(result.problems.filter(({ code }) => code !== "missing-blob"), `${name}[${index}]`).toEqual([]);
        expect(result.settled, `${name}[${index}]`).toEqual([]);
      }
    }
  });
});

describe("parseImportArchive — mode is opt-in and restore is unchanged", () => {
  it("defaults to restore when no mode is given", () => {
    const files = baseFiles({
      fileContents: { "data/tasks.ndjson": tasksFile([{ ...VALID_TASK, status: "nonsense" }]) },
    });

    const result = parseImportArchive(emptyInputWith(files));

    expect(result.problems[0]?.severity).toBe("error");
    expect(result.data).toBeNull();
    expect(result.dropped).toEqual([]);
  });

  it("restore mode refuses what import mode salvages, from the very same archive", () => {
    const files = baseFiles({
      fileContents: { "data/tasks.ndjson": tasksFile([VALID_TASK, { ...VALID_TASK, id: "t2", done: true }]) },
    });

    const strict = parseImportArchive({ ...emptyInputWith(files), mode: "restore" });
    const salvaged = parseImportArchive({ ...emptyInputWith(files), mode: "import" });

    expect(strict.data).toBeNull();
    expect(strict.dropped).toEqual([]);
    expect(salvaged.data?.tasks.map((row) => row.id)).toEqual(["t1"]);
  });

  it("reads a flawless round trip identically in both modes", () => {
    const archive = buildExportArchive({ ...emptyExportInput(), data: richProfileData() });
    const strict = parseImportArchive(toImportInput(archive));
    const salvaged = parseImportArchive({ ...toImportInput(archive), mode: "import" });

    expect(strict.problems).toEqual([]);
    expect(salvaged.problems).toEqual([]);
    expect(salvaged.dropped).toEqual([]);
    expect(salvaged.data).toEqual(strict.data);
  });
});

// --- Private notes (PRIV v1, ADR-057 §6) -------------------------------------

function b64Of(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

const PRIVATE_ATT = "0a1b2c3d-1111-4222-8333-abcdefabcdef";

const VALID_PRIVATE_NOTE = {
  type: "private-note", id: "pn-1", title: "Tajni plan",
  yjsState: b64Of(docSnapshot("Sadržaj")), plaintext: "Sadržaj",
  attachments: [{ id: PRIVATE_ATT, fileName: "slika.png", mime: "image/png", sizeBytes: 3 }],
  createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-02T00:00:00.000Z",
};

const VALID_PRIVATE_VERSION = {
  type: "private-note-version", noteId: "pn-1", seq: 1, title: "Tajni plan (staro)",
  yjsState: b64Of(docSnapshot("Staro")), plaintext: "Staro",
  attachments: [], createdAt: "2026-07-01T00:00:00.000Z",
};

/** `baseFiles` with `rows` in `data/private-notes.ndjson` — the checksum comes along for free, since the fixture computes it off the contents. */
function privateFiles(rows: readonly Record<string, unknown>[]): Map<string, string> {
  return baseFiles({ fileContents: { "data/private-notes.ndjson": ndjson(rows) } });
}

describe("parseImportArchive — private notes (PRIV v1, ADR-057 §6)", () => {
  it("round-trips the whole private section — beside data, never inside it", () => {
    const input = emptyExportInput();
    input.privateNotes = {
      notes: [
        {
          id: "pn-1", title: "Tajni plan", yjsState: b64Of(docSnapshot("Sadržaj")),
          plaintext: "Sadržaj",
          attachments: [{ id: PRIVATE_ATT, fileName: "slika.png", mime: "image/png", sizeBytes: 3 }],
          createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-02T00:00:00.000Z",
        },
      ],
      versions: [
        {
          noteId: "pn-1", seq: 2, title: "Staro", yjsState: b64Of(docSnapshot("Staro")),
          plaintext: "Staro", attachments: [], createdAt: "2026-07-01T00:00:00.000Z",
        },
      ],
    };
    const archive = buildExportArchive(input);
    const result = parseImportArchive(toImportInput(archive));

    expect(result.problems).toEqual([]);
    expect(result.privateNotes).toEqual(input.privateNotes);
    // `ProfileData` itself is untouched — the section is a parallel payload.
    expect(result.data).toEqual(input.data);
  });

  it("era: a 1.22 archive — no private file, no checksum, no manifest inventory — parses with zero private rows", () => {
    const files = baseFiles({ schemaVersion: "1.22.0" });
    // Strip what a 1.22 writer never wrote (absent-and-undeclared is nothing
    // at all under the checksum walk's union rule).
    files.delete("data/private-notes.ndjson");
    const manifest = JSON.parse(files.get("manifest.json") ?? "") as {
      checksums: Record<string, string>;
    };
    delete manifest.checksums["data/private-notes.ndjson"];
    files.set("manifest.json", JSON.stringify(manifest));

    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toEqual([]);
    expect(result.privateNotes).toEqual({ notes: [], versions: [] });
    expect(result.manifest?.privateBlobs).toEqual([]);
  });

  it("refuses a private row outside its own file", () => {
    const files = baseFiles({
      fileContents: { "data/notes.ndjson": ndjson([VALID_PRIVATE_NOTE]) },
    });
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toEqual([
      { severity: "error", code: "invalid-record", path: "data/notes.ndjson", line: 1, detail: "type" },
    ]);
  });

  it("refuses a yjsState that is not a decodable Yjs update, naming the field", () => {
    const files = privateFiles([{ ...VALID_PRIVATE_NOTE, yjsState: b64Of(new Uint8Array([9, 9, 9])) }]);
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toEqual([
      {
        severity: "error", code: "invalid-record", path: "data/private-notes.ndjson",
        line: 1, detail: "yjsState",
      },
    ]);
  });

  it("refuses a duplicate private-note id, and a version keyed on the same (noteId, seq) twice", () => {
    const blobsPresent = { privateBlobNames: new Set([PRIVATE_ATT]) };
    const withDuplicateNote = parseImportArchive(
      emptyInputWith(privateFiles([VALID_PRIVATE_NOTE, VALID_PRIVATE_NOTE]), blobsPresent),
    );
    expect(withDuplicateNote.problems).toEqual([
      { severity: "error", code: "duplicate-id", path: "data/private-notes.ndjson", line: 2, detail: "pn-1" },
    ]);

    const withDuplicateVersion = parseImportArchive(
      emptyInputWith(
        privateFiles([VALID_PRIVATE_NOTE, VALID_PRIVATE_VERSION, VALID_PRIVATE_VERSION]),
        blobsPresent,
      ),
    );
    expect(withDuplicateVersion.problems).toEqual([
      {
        severity: "error", code: "duplicate-id", path: "data/private-notes.ndjson",
        line: 3, detail: "noteId=pn-1,seq=1",
      },
    ]);
  });

  it("leaves out a version whose note the archive does not carry, in both modes", () => {
    const files = privateFiles([VALID_PRIVATE_VERSION]);

    const strict = parseImportArchive(emptyInputWith(files));
    expect(strict.problems).toEqual([
      {
        severity: "warning", code: "unknown-reference", path: "data/private-notes.ndjson",
        line: 1, detail: "noteId=pn-1",
      },
    ]);
    expect(strict.privateNotes).toEqual({ notes: [], versions: [] });
    expect(settledOf(strict)).toEqual([["private-note-version", "left out", "Tajni plan (staro)"]]);

    const salvaged = parseImportArchive({ ...emptyInputWith(files), mode: "import" });
    expect(salvaged.privateNotes).toEqual({ notes: [], versions: [] });
    // The drop is named against NO module — the private section belongs to none.
    expect(salvaged.dropped).toEqual([
      { module: null, type: "private-note-version", reason: "unknown-reference", detail: "noteId=pn-1" },
    ]);
  });

  it("warns ONCE per missing private-blob id — the rows still parse — and not at all when the id is present", () => {
    const files = privateFiles([VALID_PRIVATE_NOTE, { ...VALID_PRIVATE_VERSION, attachments: VALID_PRIVATE_NOTE.attachments }]);

    const missing = parseImportArchive(emptyInputWith(files));
    expect(missing.problems).toEqual([
      { severity: "warning", code: "missing-blob", path: `private-blobs/${PRIVATE_ATT}`, detail: PRIVATE_ATT },
    ]);
    expect(missing.privateNotes?.notes).toHaveLength(1);

    const present = parseImportArchive(
      emptyInputWith(files, { privateBlobNames: new Set([PRIVATE_ATT]) }),
    );
    expect(present.problems).toEqual([]);
  });

  it("refuses a malformed manifest privateBlobs inventory, naming the field", () => {
    const files = baseFiles();
    const manifest = JSON.parse(files.get("manifest.json") ?? "") as Record<string, unknown>;
    manifest.privateBlobs = [{ id: "", sizeBytes: 3 }];
    files.set("manifest.json", JSON.stringify(manifest));

    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toEqual([
      { severity: "error", code: "invalid-manifest", path: "manifest.json", detail: "privateBlobs[0].id" },
    ]);
  });
});

// --- ADR-063: exam topics, the weekday vector, and the block anatomy ---------

const VALID_EXAM_TOPIC = {
  type: "exam-topic", id: "top1", profileId: "profile1", examId: "ex1", name: "Grafovi",
  sortOrder: 0, confidence: 40, deckId: "dk1", cut: false,
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
};

/** `data/study.ndjson` holding the topic's whole dependency chain plus `rows`. */
function topicStudyFile(rows: readonly Record<string, unknown>[]): Map<string, string> {
  return baseFiles({
    fileContents: {
      "data/study.ndjson": ndjson([VALID_SUBJECT, VALID_EXAM, VALID_DECK, ...rows]),
    },
  });
}

describe("parseImportArchive — exam-topic records (ADR-063)", () => {
  it("parses a full topic row, nullables included", () => {
    const unknownTopic = {
      ...VALID_EXAM_TOPIC, id: "top2", sortOrder: 1, confidence: null, deckId: null, cut: true,
    };
    const result = parseImportArchive(emptyInputWith(topicStudyFile([VALID_EXAM_TOPIC, unknownTopic])));
    expect(result.problems).toEqual([]);
    expect(result.data?.examTopics).toEqual([
      {
        id: "top1", profileId: "profile1", examId: "ex1", name: "Grafovi", sortOrder: 0,
        confidence: 40, deckId: "dk1", cut: false,
        createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "top2", profileId: "profile1", examId: "ex1", name: "Grafovi", sortOrder: 1,
        confidence: null, deckId: null, cut: true,
        createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
  });

  it("refuses a malformed topic field by name", () => {
    for (const [detail, patch] of [
      ["name", { name: "" }],
      ["name", { name: "  Grafovi " }],
      ["name", { name: "x".repeat(201) }],
      ["sortOrder", { sortOrder: -1 }],
      ["confidence", { confidence: 101 }],
      ["confidence", { confidence: 40.5 }],
      ["deckId", { deckId: "" }],
      ["cut", { cut: "yes" }],
    ] as const) {
      const result = parseImportArchive(
        emptyInputWith(topicStudyFile([{ ...VALID_EXAM_TOPIC, ...patch }])),
      );
      expect(result.problems, JSON.stringify(patch)).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/study.ndjson", line: 4, detail,
      });
      expect(result.data).toBeNull();
    }
  });

  it("refuses an exam-topic record filed outside data/study.ndjson", () => {
    const files = baseFiles({ fileContents: { "data/notes.ndjson": ndjson([VALID_EXAM_TOPIC]) } });
    const result = parseImportArchive(emptyInputWith(files));
    expect(result.problems).toContainEqual({
      severity: "error", code: "invalid-record", path: "data/notes.ndjson", line: 1, detail: "type",
    });
  });

  it("restore mode: a topic without its exam is left out; a dangling deck link or block topic is cleared", () => {
    const cases: readonly [Record<string, unknown>, string, string][] = [
      [{ ...VALID_EXAM_TOPIC, examId: "missing" }, "examId=missing", "left out"],
      [{ ...VALID_EXAM_TOPIC, deckId: "missing" }, "deckId=missing", "kept"],
    ];
    for (const [row, detail, outcome] of cases) {
      const result = parseImportArchive(emptyInputWith(topicStudyFile([row])));
      expect(result.problems, detail).toContainEqual({
        severity: "warning", code: "unknown-reference", path: "data/study.ndjson", line: 4, detail,
      });
      expect(settledOf(result)).toEqual([["exam-topic", outcome, "Grafovi"]]);
    }

    const blockResult = parseImportArchive(
      emptyInputWith(
        topicStudyFile([VALID_PLAN, { ...VALID_BLOCK, topicId: "missing" }]),
      ),
    );
    expect(blockResult.problems).toContainEqual({
      severity: "warning", code: "unknown-reference", path: "data/study.ndjson", line: 5, detail: "topicId=missing",
    });
    expect(settledOf(blockResult)).toEqual([["block", "kept", null]]);
    expect(blockResult.data?.blocks[0]?.topicId).toBeNull();
  });

  it("import mode: a dropped exam takes its topics; a dangling deck link detaches; a block's lost topic detaches to null", () => {
    // The exam's subject is invalid, so the exam drops, the topic cascades
    // with it — and the plan and block fall along the same chain.
    const badSubject = { ...VALID_SUBJECT, color: "neon" };
    const files = baseFiles({
      fileContents: {
        "data/study.ndjson": ndjson([
          badSubject, VALID_EXAM, VALID_DECK, VALID_EXAM_TOPIC, VALID_PLAN,
          { ...VALID_BLOCK, topicId: "top1", kind: "revision", pinned: true },
        ]),
      },
    });

    const result = parseImportArchive(importInputWith(files));
    expect(result.data?.examTopics).toEqual([]);
    expect(result.data?.blocks).toEqual([]); // the plan fell with the exam, and the block with the plan
    expect(new Set(result.dropped.map((drop) => drop.type))).toEqual(
      new Set(["subject", "exam", "deck", "exam-topic", "plan", "block"]),
    );

    // A topic whose DECK alone is damaged keeps its row, deck link detached.
    const detachFiles = baseFiles({
      fileContents: {
        "data/study.ndjson": ndjson([
          VALID_SUBJECT, VALID_EXAM, { ...VALID_DECK, name: "" }, VALID_EXAM_TOPIC,
        ]),
      },
    });
    const detached = parseImportArchive(importInputWith(detachFiles));
    expect(detached.data?.examTopics).toHaveLength(1);
    expect(detached.data?.examTopics[0]?.deckId).toBeNull();
    expect(detached.problems).toContainEqual({
      severity: "warning", code: "unknown-reference", path: "data/study.ndjson", line: 4, detail: "deckId=dk1",
    });
  });
});

describe("parseImportArchive — the plan's weekday vector and the block's trio (ADR-063)", () => {
  it("defaults an absent weekdayMinutes to null and reads a present one strictly", () => {
    const withVector = { ...VALID_PLAN, weekdayMinutes: [60, 30, 0, 30, 0, 0, 90] };
    const result = parseImportArchive(
      emptyInputWith(topicStudyFile([VALID_PLAN, { ...withVector, id: "pl2" }])),
    );
    expect(result.problems).toEqual([]);
    expect(result.data?.plans.map((row) => row.weekdayMinutes)).toEqual([
      null,
      [60, 30, 0, 30, 0, 0, 90],
    ]);
  });

  it("refuses a malformed vector: wrong length, out-of-range entries, or all-zero", () => {
    for (const weekdayMinutes of [
      [30, 30, 30],
      [30, 30, 30, 30, 30, 30, 481],
      [30, 30, 30, 30, 30, 30, 30.5],
      [0, 0, 0, 0, 0, 0, 0],
      "svaki dan",
    ]) {
      const result = parseImportArchive(
        emptyInputWith(topicStudyFile([{ ...VALID_PLAN, weekdayMinutes }])),
      );
      expect(result.problems, JSON.stringify(weekdayMinutes)).toContainEqual(
        expect.objectContaining({ severity: "error", code: "invalid-record", line: 4 }),
      );
      expect(result.data).toBeNull();
    }
  });

  it("defaults an absent topicId/kind/pinned to null/'coverage'/false — every pre-1.25.0 block", () => {
    const result = parseImportArchive(emptyInputWith(topicStudyFile([VALID_PLAN, VALID_BLOCK])));
    expect(result.problems).toEqual([]);
    expect(result.data?.blocks[0]).toMatchObject({
      topicId: null,
      kind: "coverage",
      pinned: false,
    });
  });

  it("refuses a present-but-bad kind, pinned, or topicId strictly, in every era", () => {
    for (const [detail, patch] of [
      ["kind", { kind: "cram" }],
      ["pinned", { pinned: 1 }],
      ["topicId", { topicId: "" }],
    ] as const) {
      const result = parseImportArchive(
        emptyInputWith(topicStudyFile([VALID_PLAN, { ...VALID_BLOCK, ...patch }])),
      );
      expect(result.problems, detail).toContainEqual({
        severity: "error", code: "invalid-record", path: "data/study.ndjson", line: 5, detail,
      });
    }
  });
});
