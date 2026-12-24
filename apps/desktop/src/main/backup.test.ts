import { hostname } from "node:os";
import { describe, expect, it } from "vitest";
import {
  BACKUP_ARCHIVE_EXTENSION,
  backupFileName,
  backupOwner,
  backupProfileSlug,
  backupTimestamp,
  isBackupDue,
  selectBackupsToDelete,
} from "./backup.js";

// Local wall-clock instants, built from components exactly as `backupTimestamp`
// reads them, so these tests hold in every timezone.
const AT = new Date(2026, 6, 8, 9, 5, 7); // 2026-07-08 09:05:07 local

describe("backupProfileSlug", () => {
  it("lowercases the sanitized name and joins its words with hyphens", () => {
    expect(backupProfileSlug("Luka")).toBe("luka");
    expect(backupProfileSlug("  Moj   Profil  ")).toBe("moj-profil");
  });

  it("keeps Serbian orthography — a filename token, not an ASCII transliteration", () => {
    expect(backupProfileSlug("Škola")).toBe("škola");
  });

  it("survives filesystem-hostile names through sanitizePathSegment's rules", () => {
    expect(backupProfileSlug('a/b\\c:d*e?f"g<h>i|j')).toBe("a-b-c-d-e-f-g-h-i-j");
    expect(backupProfileSlug("CON")).toBe("con_");
  });

  it("falls back to a fixed token when the name collapses to nothing", () => {
    expect(backupProfileSlug("   ")).toBe("profil");
  });
});

describe("backupTimestamp", () => {
  it("formats the LOCAL wall clock as YYYYMMDD-HHmmss (the clock.ts idiom, never toISOString)", () => {
    expect(backupTimestamp(AT)).toBe("20260708-090507");
  });

  it("zero-pads every component", () => {
    expect(backupTimestamp(new Date(2026, 0, 2, 3, 4, 5))).toBe("20260102-030405");
  });
});

const PROFILE = "01a29ff6-2681-7000-8826-4f82d9ec428b";
const LUKA = backupOwner(PROFILE, "RADNI-STO");

describe("backupOwner", () => {
  it("is the same for one profile on one computer, and differs for another of either", () => {
    expect(backupOwner(PROFILE, "RADNI-STO")).toBe(LUKA);
    expect(LUKA).toMatch(/^[0-9a-f]{10}$/);
    expect(backupOwner(PROFILE, "LAPTOP")).not.toBe(LUKA);
    expect(backupOwner("01a29ff6-2681-7000-8826-4f82d9ec428c", "RADNI-STO")).not.toBe(LUKA);
  });

  it("takes this computer when none is named", () => {
    expect(backupOwner(PROFILE)).toBe(backupOwner(PROFILE, hostname()));
  });
});

describe("backupFileName", () => {
  it("composes name, owner, timestamp and the manual encrypted export's exact extension", () => {
    expect(backupFileName("Luka", LUKA, AT)).toBe(`nexus-auto-luka-${LUKA}-20260708-090507.nexus`);
    expect(BACKUP_ARCHIVE_EXTENSION).toBe(".nexus");
  });
});

describe("selectBackupsToDelete", () => {
  const file = (owner: string, day: number, name = "Luka"): string =>
    backupFileName(name, owner, new Date(2026, 6, day, 9, 0, 0));

  it("returns the oldest files beyond keepLast, oldest first", () => {
    const names = [5, 1, 4, 2, 3].map((day) => file(LUKA, day));
    expect(selectBackupsToDelete(names, LUKA, 3, file(LUKA, 5))).toEqual([file(LUKA, 1), file(LUKA, 2)]);
  });

  it("returns nothing while the folder holds keepLast files or fewer", () => {
    expect(selectBackupsToDelete([file(LUKA, 1), file(LUKA, 2)], LUKA, 2, file(LUKA, 2))).toEqual([]);
    expect(selectBackupsToDelete([], LUKA, 2, file(LUKA, 2))).toEqual([]);
  });

  it("leaves the backups of another profile and another computer that carry the same name", () => {
    const others = [
      backupOwner(PROFILE, "LAPTOP"),
      backupOwner("01a29ff6-2681-7000-8826-4f82d9ec428c", "RADNI-STO"),
    ].flatMap((owner) => [1, 2, 3].map((day) => file(owner, day)));
    const names = [...others, file(LUKA, 4), file(LUKA, 5), file(LUKA, 6)];
    expect(selectBackupsToDelete(names, LUKA, 2, file(LUKA, 6))).toEqual([file(LUKA, 4)]);
  });

  it("leaves what does not say whose it is, and everything that is not a finished backup", () => {
    const names = [
      // Written before the owner was in the name.
      "nexus-auto-luka-20260101-090000.nexus",
      // A crashed run's partial, a manual export, arbitrary neighbours.
      `${file(LUKA, 1)}.partial`,
      "nexus-export-2026-07-01.nexus",
      "porodica.jpg",
      // Near-misses: a malformed timestamp and a foreign extension.
      `nexus-auto-luka-${LUKA}-2026-07-01.nexus`,
      `nexus-auto-luka-${LUKA}-20260629-090000.nexus.zip`,
    ];
    expect(selectBackupsToDelete([...names, file(LUKA, 8), file(LUKA, 9)], LUKA, 2, file(LUKA, 9))).toEqual([]);
  });

  it("counts the files a renamed profile wrote under its earlier name", () => {
    const names = [file(LUKA, 1, "Ana"), file(LUKA, 2, "Žika"), file(LUKA, 3)];
    expect(selectBackupsToDelete(names, LUKA, 2, file(LUKA, 3))).toEqual([file(LUKA, 1, "Ana")]);
  });

  it("never returns the file just written, even beside files dated after it", () => {
    const names = [20, 21, 22].map((day) => file(LUKA, day));
    expect(selectBackupsToDelete([...names, file(LUKA, 8)], LUKA, 2, file(LUKA, 8))).toEqual([
      file(LUKA, 20),
      file(LUKA, 21),
    ]);
  });
});

describe("isBackupDue", () => {
  const now = new Date("2026-07-08T09:00:00.000Z");

  it("is due when no run was ever recorded", () => {
    expect(isBackupDue(null, "daily", now)).toBe(true);
    expect(isBackupDue(null, "weekly", now)).toBe(true);
  });

  it("daily: due at 24 hours, not a moment before", () => {
    expect(isBackupDue("2026-07-07T09:00:00.001Z", "daily", now)).toBe(false);
    expect(isBackupDue("2026-07-07T09:00:00.000Z", "daily", now)).toBe(true);
    expect(isBackupDue("2026-07-05T09:00:00.000Z", "daily", now)).toBe(true);
  });

  it("weekly: due at 7 whole days", () => {
    expect(isBackupDue("2026-07-02T09:00:00.000Z", "weekly", now)).toBe(false);
    expect(isBackupDue("2026-07-01T09:00:00.000Z", "weekly", now)).toBe(true);
  });

  it("treats an unreadable stamp as due — a corrupt row must never silently stop backups", () => {
    expect(isBackupDue("yesterday", "daily", now)).toBe(true);
  });
});
