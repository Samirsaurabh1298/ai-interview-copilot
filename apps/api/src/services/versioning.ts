import crypto from "node:crypto";
import type {
  AssessmentVersion,
  AssessmentVersionSnapshot,
  PublishVersionRequest,
} from "@ai-copilot/contracts";
import type { AssessmentTemplateService } from "./template.js";
import { VersioningRepository } from "../repositories/versioning.repo.js";

export class VersionNotFoundError extends Error {
  constructor(message = "Assessment version not found") {
    super(message);
    this.name = "VersionNotFoundError";
  }
}

export class VersionImmutableViolationError extends Error {
  constructor(message = "Operation rejected: Published assessment versions are strictly immutable and cannot be modified") {
    super(message);
    this.name = "VersionImmutableViolationError";
  }
}

export class AssessmentVersioningService {
  private versionsById = new Map<string, AssessmentVersion>();
  private versionsByTemplateId = new Map<string, AssessmentVersion[]>();
  private repo: VersioningRepository;

  constructor(repo?: VersioningRepository) {
    this.repo = repo ?? new VersioningRepository();
  }

  public getRepo(): VersioningRepository {
    return this.repo;
  }

  public async loadFromDatabase(templateId?: string): Promise<void> {
    try {
      const versions = templateId
        ? await this.repo.listByTemplate(templateId)
        : await this.repo.listAll();
      if (templateId) {
        this.versionsByTemplateId.set(templateId, versions);
      }
      for (const v of versions) {
        this.versionsById.set(v.id, v);
        if (!templateId) {
          const list = this.versionsByTemplateId.get(v.templateId) ?? [];
          if (!list.some((item) => item.id === v.id)) {
            list.push(v);
            this.versionsByTemplateId.set(v.templateId, list);
          }
        }
      }
    } catch (err) {
      console.error("[AssessmentVersioningService] Failed to load from database:", err);
    }
  }

  public computeContentHash(snapshot: AssessmentVersionSnapshot): string {
    const canonical = {
      attemptDurationMinutes: snapshot.attemptDurationMinutes ?? snapshot.durationMinutes,
      durationMinutes: snapshot.durationMinutes,
      language: snapshot.language,
      rubricDimensionWeights: Object.keys(snapshot.rubricDimensionWeights)
        .sort()
        .reduce((acc, key) => {
          acc[key] = snapshot.rubricDimensionWeights[key]!;
          return acc;
        }, {} as Record<string, number>),
      starterCode: (snapshot.starterCode || "").trim(),
      submissionDeadlineDays: snapshot.submissionDeadlineDays ?? 7,
      tasks: (snapshot.tasks || []).map((t) => ({
        id: t.id,
        type: t.type,
        title: t.title,
        orderIndex: t.orderIndex,
        points: t.points,
        isRequired: t.isRequired,
        aiPolicy: t.aiPolicy,
        config: t.config,
      })),
      targetRole: snapshot.targetRole.trim(),
      title: snapshot.title.trim(),
      toolPolicy: {
        allowedModel: snapshot.toolPolicy.allowedModel,
        allowedProvider: snapshot.toolPolicy.allowedProvider,
        maxBudgetUsd: snapshot.toolPolicy.maxBudgetUsd,
        timeLimitSeconds: snapshot.toolPolicy.timeLimitSeconds,
        warningThresholdPercent: snapshot.toolPolicy.warningThresholdPercent,
      },
      verificationTestCode: (snapshot.verificationTestCode || "").trim(),
    };

    return crypto
      .createHash("sha256")
      .update(JSON.stringify(canonical))
      .digest("hex");
  }

  public async publishVersion(
    req: PublishVersionRequest,
    templateService: AssessmentTemplateService,
    memberId?: string
  ): Promise<AssessmentVersion> {
    const template = templateService.getTemplateById(req.organizationId, req.templateId);
    if (!template) {
      throw new VersionNotFoundError(
        `Template '${req.templateId}' does not exist in organization '${req.organizationId}'`
      );
    }

    const existingVersions = this.versionsByTemplateId.get(req.templateId) ?? [];
    const latestVersion = existingVersions[existingVersions.length - 1];
    const base = latestVersion?.snapshot ?? template;

    const snapshot: AssessmentVersionSnapshot = {
      title: req.title ?? base.title,
      description: req.description ?? base.description,
      targetRole: req.targetRole ?? base.targetRole,
      difficulty: req.difficulty ?? base.difficulty,
      language: req.language ?? base.language,
      durationMinutes: req.durationMinutes ?? base.durationMinutes,
      attemptDurationMinutes:
        req.attemptDurationMinutes ?? base.attemptDurationMinutes ?? base.durationMinutes ?? 90,
      submissionDeadlineDays: req.submissionDeadlineDays ?? base.submissionDeadlineDays ?? 7,
      tasks: req.tasks ?? base.tasks ?? [],
      starterCode: req.starterCode ?? base.starterCode,
      solutionCode: req.solutionCode ?? base.solutionCode,
      verificationTestCode: req.verificationTestCode ?? base.verificationTestCode,
      toolPolicy: req.toolPolicy ? { ...req.toolPolicy } : { ...base.toolPolicy },
      rubricDimensionWeights: req.rubricDimensionWeights
        ? { ...req.rubricDimensionWeights }
        : { ...base.rubricDimensionWeights },
    };

    const contentHash = this.computeContentHash(snapshot);

    const versionNumber = this.computeNextVersionNumber(
      latestVersion?.versionNumber,
      req.versionType
    );
    const versionId = "ver_" + contentHash.substring(0, 12) + "_" + Date.now();
    const now = new Date();

    const version: AssessmentVersion = {
      id: versionId,
      templateId: req.templateId,
      organizationId: req.organizationId,
      versionNumber,
      contentHash,
      changelogNotes: req.changelogNotes,
      snapshot,
      isLocked: true,
      publishedByMemberId: memberId,
      publishedAt: now,
    };

    // Deep freeze snapshot to enforce runtime immutability in Node memory
    Object.freeze(version.snapshot);
    Object.freeze(version.snapshot.toolPolicy);
    Object.freeze(version.snapshot.rubricDimensionWeights);
    Object.freeze(version);

    // Durable write-through to PostgreSQL (propagate errors cleanly before mutating memory)
    await this.repo.create(version);

    this.versionsById.set(versionId, version);

    existingVersions.push(version);
    this.versionsByTemplateId.set(req.templateId, existingVersions);

    // Update parent template status to published
    await templateService.publishTemplateAsync(req.organizationId, req.templateId);

    return version;
  }

  public getVersionById(versionId: string, orgId?: string): AssessmentVersion | undefined {
    const version = this.versionsById.get(versionId);
    if (!version) return undefined;
    if (orgId && version.organizationId !== orgId) {
      return undefined;
    }
    return version;
  }

  public listVersionsForTemplate(templateId: string, orgId: string): AssessmentVersion[] {
    const versions = this.versionsByTemplateId.get(templateId) ?? [];
    return versions.filter((v) => v.organizationId === orgId);
  }

  /**
   * Resolves the exact immutable snapshot a session or invitation was bound to.
   * When session.versionId is set, NEVER falls back to the mutable live template.
   */
  public getSnapshotForSession(
    session: { organizationId: string; templateId: string; versionId?: string | undefined },
    templateService?: AssessmentTemplateService
  ): {
    snapshot: AssessmentVersionSnapshot;
    versionId?: string;
    contentHash: string;
  } {
    if (session.versionId) {
      const version = this.getVersionById(session.versionId, session.organizationId);
      if (!version) {
        throw new VersionNotFoundError(
          `Assessment version '${session.versionId}' not found for organization '${session.organizationId}'`
        );
      }
      return {
        snapshot: version.snapshot,
        versionId: version.id,
        contentHash: version.contentHash,
      };
    }

    // Legacy / synthetic direct session fallback (when created without invitation/versionId)
    const template = templateService?.getTemplateById(session.organizationId, session.templateId);
    if (!template) {
      throw new VersionNotFoundError(
        `Template '${session.templateId}' not found in organization '${session.organizationId}'`
      );
    }
    const snapshot: AssessmentVersionSnapshot = {
      title: template.title,
      description: template.description,
      targetRole: template.targetRole,
      difficulty: template.difficulty,
      language: template.language,
      durationMinutes: template.durationMinutes,
      attemptDurationMinutes: template.attemptDurationMinutes ?? template.durationMinutes ?? 90,
      submissionDeadlineDays: template.submissionDeadlineDays ?? 7,
      tasks: template.tasks ?? [],
      starterCode: template.starterCode,
      solutionCode: template.solutionCode,
      verificationTestCode: template.verificationTestCode,
      toolPolicy: template.toolPolicy,
      rubricDimensionWeights: template.rubricDimensionWeights,
    };
    return {
      snapshot,
      contentHash: this.computeContentHash(snapshot),
    };
  }

  public verifyVersionIntegrity(versionId: string): {
    verified: boolean;
    contentHash: string;
    computedHash: string;
  } {
    const version = this.versionsById.get(versionId);
    if (!version) {
      throw new VersionNotFoundError(`Version '${versionId}' not found`);
    }

    const computedHash = this.computeContentHash(version.snapshot);
    return {
      verified: computedHash === version.contentHash,
      contentHash: version.contentHash,
      computedHash,
    };
  }

  private computeNextVersionNumber(
    latestSemver?: string,
    type: "major" | "minor" | "patch" = "minor"
  ): string {
    if (!latestSemver) return "1.0.0";

    const parts = latestSemver.split(".").map(Number);
    let major = parts[0] || 1;
    let minor = parts[1] || 0;
    let patch = parts[2] || 0;

    if (type === "major") {
      major += 1;
      minor = 0;
      patch = 0;
    } else if (type === "patch") {
      patch += 1;
    } else {
      // default minor
      minor += 1;
      patch = 0;
    }

    return `${major}.${minor}.${patch}`;
  }
}

