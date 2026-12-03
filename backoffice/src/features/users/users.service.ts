import {
  arrayUnion,
  collection,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
  or,
  writeBatch,
} from "firebase/firestore";
import { db } from "../../firebase/client";

export type ApprovalStatus = "pending" | "approved" | "rejected" | "suspended";
export type ProfileStatus = "incomplete" | "ready_for_review";

export type UserRow = {
  id: string;
  fullName?: string;
  firstName?: string;
  lastName?: string;
  legalBusinessNameDraft?: string;
  phone?: string;
  email?: string;
  role?: string;
  approvalStatus?: ApprovalStatus | string;
  profileStatus?: ProfileStatus | string; // set by worker when they tap "Submit for review"
  profileSubmittedAt?: any;               // timestamp when worker submitted for review
  createdAt?: any;
  updatedAt?: any;
  skills?: string[];

  dateOfBirth?: string;
  nationality?: string;
  passportNumber?: string;
  passportExpiryDate?: string;
  passportIssuingCountry?: string;
  address?: { street?: string; suburb?: string; city?: string; postcode?: string };
  rightToWorkNz?: string;
  idDocument?: { url?: string };
  visaDocument?: { url?: string };
  cv?: { url?: string };
  references?: Array<{ name?: string; company?: string; role?: string; phone?: string; email?: string }>;
  criminalCheckConsent?: boolean;
  termsAccepted?: boolean;

  // Computed client-side by isWorkerProfileComplete() — not stored in Firestore.
  // This is the source of truth Backoffice uses for "ready to review," independent
  // of the mobile app's (now non-blocking) profileStatus flag — see CLAUDE.md.
  profileComplete?: boolean;
  missingProfileFields?: string[];

  statusReason?: string;
  statusUpdatedAt?: any;
  statusUpdatedBy?: string;

  // Gmail-style "needs review" flag — separate from profileComplete (which is
  // purely derived from field data) and from approvalStatus (which only changes
  // on Approve/Reject). Lets staff dismiss the yellow dot after they've looked
  // at a complete profile, and bring it back later if they want to revisit it.
  // Undefined is treated as "needs review" so existing complete profiles keep
  // showing the dot until someone explicitly clears it.
  needsReview?: boolean;
  reviewedAt?: any;
  reviewedBy?: string;

  statusHistory?: Array<{
    at?: any;
    by?: string;
    from?: string | null;
    to?: string;
    reason?: string | null;
  }>;
};

// Kept in sync with REQUIRES_VISA_DOC_OPTIONS in
// src/app/screens/tabs/Profile.jsx (mobile app). "NZ Resident" needs a
// supporting doc (proof of a valid INZ residence visa) but no expiry date.
const REQUIRES_VISA_DOC_OPTIONS = [
  "NZ Resident",
  "Working Holiday Visa",
  "Work Visa",
  "Open Work Visa",
  "Partner Visa",
  "Student Visa",
  "Other",
];

/**
 * A name to show for this user, falling back to firstName+lastName when
 * fullName is missing or blank. fullName is only ever written by the
 * email/password signup flow and by the mobile app's own profile save — a
 * worker who signed up with Apple/Google and hasn't saved their profile since
 * has firstName/lastName but no fullName at all, which otherwise showed as
 * "Unnamed worker" here even though their name was right there on the record
 * (and in the First name / Last name fields below it).
 */
export function displayName(u: Pick<UserRow, "fullName" | "firstName" | "lastName">): string {
  if (u.fullName?.trim()) return u.fullName.trim();
  return [u.firstName, u.lastName]
    .filter((part) => part?.trim())
    .join(" ");
}

/**
 * Objectively checks whether a worker's profile has every field QuickCrew needs
 * before approving them — computed here in Backoffice rather than trusted from the
 * mobile app's profileStatus flag. The mobile app no longer blocks its "Submit for
 * review" button on completeness (Apple App Review guideline 5.1.1 — apps can't
 * require personal info that isn't needed to use the app's core features), so this
 * is now the single source of truth for the "ready to review" signal.
 */
export function isWorkerProfileComplete(u: UserRow): { complete: boolean; missing: string[] } {
  const missing: string[] = [];

  if (!u.firstName?.trim() || !u.lastName?.trim()) missing.push("Full name");
  if (!u.phone?.trim()) missing.push("Phone number");
  if (!u.dateOfBirth?.trim()) missing.push("Date of birth");
  if (!u.nationality?.trim()) missing.push("Nationality");
  if (!u.passportNumber?.trim()) missing.push("Passport number");
  if (!u.passportExpiryDate?.trim()) missing.push("Passport expiry date");
  if (!u.passportIssuingCountry?.trim()) missing.push("Passport issuing country");
  if (!u.address?.street?.trim()) missing.push("Street address");
  if (!u.address?.city?.trim()) missing.push("City");
  if (!u.rightToWorkNz?.trim()) missing.push("Right to work in NZ");
  if (!u.idDocument?.url) missing.push("ID document");
  if (REQUIRES_VISA_DOC_OPTIONS.includes(u.rightToWorkNz || "") && !u.visaDocument?.url) {
    missing.push("Visa document");
  }
  if (!u.cv?.url) missing.push("Resume / CV");
  if (!Array.isArray(u.references) || u.references.length < 2) {
    missing.push(`Work experience (${u.references?.length || 0}/2 references)`);
  }
  if (!u.criminalCheckConsent) missing.push("Criminal check consent");
  if (!u.termsAccepted) missing.push("Terms and conditions");

  return { complete: missing.length === 0, missing };
}

export async function listWorkersByStatus(status: ApprovalStatus): Promise<UserRow[]> {
  const q = query(
    collection(db, "users"),
    where("role", "==", "worker"),
    where("approvalStatus", "==", status),
    orderBy("createdAt", "desc")
  );

  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
}

export async function listEmployersByStatus(status: ApprovalStatus): Promise<UserRow[]> {
  const q = query(
    collection(db, "users"),
    where("role", "==", "employer"),
    where("approvalStatus", "==", status),
    orderBy("createdAt", "desc")
  );

  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
}

// Backward compatible
export async function listPendingWorkers(): Promise<UserRow[]> {
  return listWorkersByStatus("pending");
}

/**
 * Lists all users that need attention in Backoffice: every worker/employer with
 * approvalStatus "pending". Readiness ("ready to review") is computed here via
 * isWorkerProfileComplete() by checking the worker's actual field values, rather
 * than trusting the mobile app to have gated its "Submit for review" button on
 * completeness — the app no longer does that (see CLAUDE.md, Apple guideline 5.1.1).
 * Complete profiles are sorted first so reviewers see the actionable ones up top;
 * incomplete ones still show, so nothing worker-side stays invisible to QuickCrew.
 */
export async function listPendingUsers(): Promise<UserRow[]> {
  const pendingEmployers = await listEmployersByStatus("pending");
  const pendingWorkers = await listWorkersByStatus("pending");

  const workersWithCompleteness = pendingWorkers.map((w) => {
    const { complete, missing } = isWorkerProfileComplete(w);
    return { ...w, profileComplete: complete, missingProfileFields: missing };
  });

  workersWithCompleteness.sort((a, b) => {
    if (a.profileComplete !== b.profileComplete) return a.profileComplete ? -1 : 1;
    // Within the same completeness bucket, most recently submitted/updated first.
    const aTime = a.profileSubmittedAt?.toMillis?.() ?? a.updatedAt?.toMillis?.() ?? 0;
    const bTime = b.profileSubmittedAt?.toMillis?.() ?? b.updatedAt?.toMillis?.() ?? 0;
    return bTime - aTime;
  });

  return [...workersWithCompleteness, ...pendingEmployers];
}

type SetWorkerStatusArgs = {
  userId: string;
  adminUid: string;
  to: ApprovalStatus;
  skills?: string[];
  reason?: string | null;
  from?: string | null;
};

export async function setWorkerStatus({
  userId,
  adminUid,
  to,
  skills = [],
  reason = null,
  from = null,
}: SetWorkerStatusArgs) {
  if (!userId) throw new Error("Missing userId");
  if (!adminUid) throw new Error("Missing admin uid");
  if (!to) throw new Error("Missing next status");

  const cleanReason = typeof reason === "string" ? reason.trim() : "";

  if ((to === "rejected" || to === "suspended") && !cleanReason) {
    throw new Error("Reason is required for rejected/suspended.");
  }

  const ref = doc(db, "users", userId);

  await updateDoc(ref, {
    approvalStatus: to,
    skills: Array.isArray(skills) ? skills : [],

    statusReason: cleanReason || null,
    statusUpdatedAt: serverTimestamp(),
    statusUpdatedBy: adminUid,

    ...(to === "approved" ? { approvedAt: serverTimestamp(), approvedBy: adminUid } : {}),
    // Reinstating someone out of "suspended" is meant to be a clean slate — otherwise
    // lateCancellationCount only ever grows and can never come back down, so anyone
    // ever suspended for this reason would stay one late cancellation away from an
    // instant re-suspension forever, no matter how long ago or how it was resolved.
    ...(to === "approved" && from === "suspended" ? { lateCancellationCount: 0 } : {}),
    ...(to === "rejected" ? { rejectedAt: serverTimestamp(), rejectedBy: adminUid } : {}),
    ...(to === "suspended" ? { suspendedAt: serverTimestamp(), suspendedBy: adminUid } : {}),
    ...(to === "pending" ? { movedToPendingAt: serverTimestamp(), movedToPendingBy: adminUid } : {}),

    statusHistory: arrayUnion({
      at: new Date(),
      by: adminUid,
      from: from || null,
      to,
      reason: cleanReason || null,
    }),

    updatedAt: serverTimestamp(),
  });

  // Suspending a worker who's currently assigned/confirmed to an upcoming shift
  // must detach them and reopen the shift — otherwise the business is stuck with
  // a shift silently assigned to someone who can no longer work it. Naturally a
  // no-op for employers (their uid never appears as assignedWorkerUid/filledByUid
  // on any job), so this doesn't need a role check. Uses admin's existing blanket
  // write access (firestore.rules: `allow update, delete: if isAdmin()` on jobs/
  // assignments/workerShiftDayLocks) — no new rules needed.
  if (to === "suspended") {
    const TERMINAL_JOB_STATUSES = ["cancelled", "cancel", "finished", "completed"];
    const assignedFields = ["assignedWorkerUid", "filledByUid"] as const;

    for (const field of assignedFields) {
      const jobsSnap = await getDocs(
        query(collection(db, "jobs"), where(field, "==", userId))
      );

      for (const jobDoc of jobsSnap.docs) {
        const job = jobDoc.data() as any;
        const jobStatus = String(job?.status || "").toLowerCase();
        if (TERMINAL_JOB_STATUSES.includes(jobStatus)) continue;

        const batch = writeBatch(db);

        // Reopen the shift for another worker to take, instead of cancelling it —
        // the shift itself is still legitimate, only this worker can't work it.
        // But only if it hasn't started yet — reopening a shift already underway
        // (or past) as "open" would be a stale/nonsensical listing (same
        // reasoning as deleteAccount's matching worker-detach path).
        const startTs = job?.shiftStartAt;
        const startMs =
          startTs && typeof startTs.toMillis === "function" ? startTs.toMillis() : NaN;
        const hasNotStartedYet = Number.isFinite(startMs) && startMs > Date.now();

        if (hasNotStartedYet) {
          batch.update(jobDoc.ref, {
            status: "open",
            assignedWorkerUid: null,
            assignedAt: null,
            filledByUid: null,
            assignmentId: null,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.update(jobDoc.ref, {
            status: "cancelled",
            cancelledAt: serverTimestamp(),
            cancelReason: "worker_suspended",
            updatedAt: serverTimestamp(),
          });
        }

        batch.set(
          doc(db, "assignments", `${jobDoc.id}_${userId}`),
          {
            status: "cancelled",
            cancelledAt: serverTimestamp(),
            cancelReason: "worker_suspended",
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );

        const shiftDate = String(job?.shiftDate || "").trim();
        if (shiftDate) {
          batch.delete(doc(db, "workerShiftDayLocks", `${userId}_${shiftDate}`));
        }

        await batch.commit();
      }
    }

    // Suspending an EMPLOYER, on the other hand, cancels every non-terminal job
    // they created — mirrors functions/index.js's deleteAccount employer cascade
    // exactly. Unlike the worker case above, there's no "reopen" option: the
    // business itself is suspended, not just unavailable, so a worker with an
    // upcoming shift needs to see it as cancelled, not sit there as if nothing
    // happened. Naturally a no-op for workers (their uid is never createdBy on
    // any job), so — same as the worker cascade above — no role check needed.
    const createdJobsSnap = await getDocs(
      query(collection(db, "jobs"), where("createdBy", "==", userId))
    );

    for (const jobDoc of createdJobsSnap.docs) {
      const job = jobDoc.data() as any;
      const jobStatus = String(job?.status || "").toLowerCase();
      if (TERMINAL_JOB_STATUSES.includes(jobStatus)) continue;

      const batch = writeBatch(db);

      batch.update(jobDoc.ref, {
        status: "cancelled",
        cancelledAt: serverTimestamp(),
        cancelReason: "employer_suspended",
        updatedAt: serverTimestamp(),
      });

      const attachedWorkerUid = job?.assignedWorkerUid || job?.filledByUid;
      if (attachedWorkerUid) {
        const assignmentSnap = await getDoc(
          doc(db, "assignments", `${jobDoc.id}_${attachedWorkerUid}`)
        );
        if (assignmentSnap.exists() && assignmentSnap.data()?.hoursSubmitted !== true) {
          batch.update(assignmentSnap.ref, {
            status: "cancelled",
            cancelledAt: serverTimestamp(),
            cancelReason: "employer_suspended",
            updatedAt: serverTimestamp(),
          });
        }
      }

      const appsSnap = await getDocs(
        query(
          collection(db, "applications"),
          where("jobId", "==", jobDoc.id),
          where("orgId", "==", job.orgId || null),
          where("status", "in", ["pending", "accepted"])
        )
      );

      appsSnap.docs.forEach((appDoc) => {
        const app = appDoc.data() as any;
        batch.update(appDoc.ref, {
          status: "job_cancelled",
          cancelledAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        const appWorkerUid = app?.workerUid || app?.workerId;
        const appShiftDate = String(app?.shiftDate || "").trim();
        if (appWorkerUid && appShiftDate) {
          batch.delete(doc(db, "workerShiftDayLocks", `${appWorkerUid}_${appShiftDate}`));
        }
      });

      await batch.commit();
    }
  }

  return { ok: true };
}

export async function approveWorker({
  userId,
  adminUid,
  skills,
}: {
  userId: string;
  adminUid: string;
  skills: string[];
}) {
  return setWorkerStatus({
    userId,
    adminUid,
    to: "approved",
    skills: skills || [],
    reason: null,
    from: null,
  });
}

export async function rejectWorker({
  userId,
  adminUid,
  skills,
  reason,
}: {
  userId: string;
  adminUid: string;
  skills: string[];
  reason?: string;
}) {
  return setWorkerStatus({
    userId,
    adminUid,
    to: "rejected",
    skills: skills || [],
    reason: reason || "",
    from: null,
  });
}

/**
 * Clears the "needs review" dot for a user — called when staff open a complete
 * profile, and also available as an explicit action. Independent of
 * approvalStatus: marking someone reviewed doesn't approve/reject them, it just
 * tracks that a human has looked at this profile.
 */
export async function markUserReviewed(userId: string, adminUid: string) {
  if (!userId) throw new Error("Missing userId");
  if (!adminUid) throw new Error("Missing admin uid");

  await updateDoc(doc(db, "users", userId), {
    needsReview: false,
    reviewedAt: serverTimestamp(),
    reviewedBy: adminUid,
  });
}

/**
 * Brings the "needs review" dot back — the Gmail "mark as unread" equivalent,
 * for a profile staff want to flag for another look later.
 */
export async function markUserNeedsReview(userId: string, adminUid: string) {
  if (!userId) throw new Error("Missing userId");
  if (!adminUid) throw new Error("Missing admin uid");

  await updateDoc(doc(db, "users", userId), {
    needsReview: true,
    reviewedAt: null,
    reviewedBy: adminUid,
  });
}