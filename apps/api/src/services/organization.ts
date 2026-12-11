import type {
  Organization,
  OrganizationMember,
  CreateOrganizationRequest,
  InviteMemberRequest,
  MembershipRole,
  DataRetentionDays,
} from "@ai-copilot/contracts";
import { OrganizationRepository } from "../repositories/organization.repo.js";

export class TenantNotFoundError extends Error {
  constructor(message = "Organization not found") {
    super(message);
    this.name = "TenantNotFoundError";
  }
}

export class MembershipConflictError extends Error {
  constructor(message = "Member with this email already belongs to the organization") {
    super(message);
    this.name = "MembershipConflictError";
  }
}

export class MemberNotFoundError extends Error {
  constructor(message = "Member not found in organization") {
    super(message);
    this.name = "MemberNotFoundError";
  }
}

export class TenantOperationForbiddenError extends Error {
  constructor(message = "Operation forbidden: cannot remove or demote the sole organization owner") {
    super(message);
    this.name = "TenantOperationForbiddenError";
  }
}

export class OrganizationService {
  private organizations = new Map<string, Organization>();
  private orgIdBySlug = new Map<string, string>();
  // Key: orgId -> Map<memberId, OrganizationMember>
  private membersByOrg = new Map<string, Map<string, OrganizationMember>>();
  private pendingWrites = new Set<Promise<unknown>>();
  private repo: OrganizationRepository;

  constructor(repo?: OrganizationRepository) {
    this.repo = repo ?? new OrganizationRepository();
  }

  public getRepo(): OrganizationRepository {
    return this.repo;
  }

  private trackWrite<T>(promise: Promise<T>): Promise<T> {
    const tracked = promise.finally(() => {
      this.pendingWrites.delete(tracked);
    });
    this.pendingWrites.add(tracked);
    return tracked;
  }

  public async flush(): Promise<void> {
    if (this.pendingWrites.size === 0) return;
    await Promise.all(Array.from(this.pendingWrites));
  }

  public async loadFromDatabase(): Promise<void> {
    try {
      const orgs = await this.repo.list();
      for (const org of orgs) {
        this.organizations.set(org.id, org);
        this.orgIdBySlug.set(org.slug.toLowerCase().trim(), org.id);
        const members = await this.repo.listMembers(org.id);
        const memberMap = new Map<string, OrganizationMember>();
        for (const m of members) {
          if (m.status !== "removed") {
            memberMap.set(m.id, m);
          }
        }
        this.membersByOrg.set(org.id, memberMap);
      }
    } catch (err) {
      console.error("[OrganizationService] Failed to load from database:", err);
    }
  }

  public createOrganization(req: CreateOrganizationRequest): {
    organization: Organization;
    ownerMember: OrganizationMember;
  } {
    const slug = req.slug ?? this.generateSlug(req.name);

    if (this.orgIdBySlug.has(slug)) {
      throw new MembershipConflictError(`Organization slug '${slug}' is already taken`);
    }

    const orgId = "org_" + Math.random().toString(36).substring(2, 9) + "_" + Date.now();
    const ownerMemberId = "mem_" + Math.random().toString(36).substring(2, 9) + "_" + Date.now();
    const ownerUserId = "usr_" + Math.random().toString(36).substring(2, 9);

    const now = new Date();
    const organization: Organization = {
      id: orgId,
      slug,
      name: req.name.trim(),
      plan: req.plan ?? "pilot",
      dataRetentionDays: req.dataRetentionDays ?? 90,
      settings: {
        defaultAiBudgetUsd: 0.25,
        enforcePatchReview: true,
        allowedProviders: ["openai", "groq"],
        maxConcurrentSessions: 10,
      },
      createdAt: now,
      updatedAt: now,
    };

    const ownerMember: OrganizationMember = {
      id: ownerMemberId,
      organizationId: orgId,
      userId: ownerUserId,
      email: req.ownerEmail.toLowerCase().trim(),
      name: req.ownerName.trim(),
      role: "owner",
      status: "active",
      tokenVersion: 1,
      createdAt: now,
      updatedAt: now,
    };

    this.organizations.set(orgId, organization);
    this.orgIdBySlug.set(slug, orgId);

    const orgMembers = new Map<string, OrganizationMember>();
    orgMembers.set(ownerMemberId, ownerMember);
    this.membersByOrg.set(orgId, orgMembers);

    this.trackWrite(this.repo.create(organization, ownerMember));

    return { organization, ownerMember };
  }

  public async createOrganizationAsync(req: CreateOrganizationRequest): Promise<{
    organization: Organization;
    ownerMember: OrganizationMember;
  }> {
    const res = this.createOrganization(req);
    try {
      await this.flush();
      return res;
    } catch (err) {
      this.organizations.delete(res.organization.id);
      this.orgIdBySlug.delete(res.organization.slug);
      this.membersByOrg.delete(res.organization.id);
      throw err;
    }
  }

  public async updateRetentionDaysAsync(
    orgId: string,
    dataRetentionDays: DataRetentionDays
  ): Promise<Organization> {
    const org = this.organizations.get(orgId);
    if (!org) {
      throw new TenantNotFoundError(`Organization '${orgId}' does not exist`);
    }
    org.dataRetentionDays = dataRetentionDays;
    org.updatedAt = new Date();
    const persisted = await this.repo.updateRetentionDays(orgId, dataRetentionDays);
    if (persisted) {
      this.organizations.set(orgId, persisted);
      return persisted;
    }
    return org;
  }

  public getOrganizationById(orgId: string): Organization | undefined {
    return this.organizations.get(orgId);
  }

  public getOrganizationBySlug(slug: string): Organization | undefined {
    const orgId = this.orgIdBySlug.get(slug.toLowerCase().trim());
    if (!orgId) return undefined;
    return this.organizations.get(orgId);
  }

  public async seedDefaultOrganizationsAsync(): Promise<Organization[]> {
    if (this.organizations.size === 0) {
      const { organization } = await this.createOrganizationAsync({
        name: "Acme Corp (Engineering)",
        slug: "acme-corp",
        plan: "enterprise",
        ownerEmail: "lead@acme.corp",
        ownerName: "Engineering Hiring Lead",
      });

      await this.inviteMemberAsync(organization.id, {
        name: "Devon Vance (Platform Lead)",
        email: "devon@acme.corp",
        role: "admin",
      });
      await this.inviteMemberAsync(organization.id, {
        name: "Priya Sharma (Staff Interviewer)",
        email: "priya@acme.corp",
        role: "interviewer",
      });
      await this.inviteMemberAsync(organization.id, {
        name: "Marcus Chen (Code Reviewer)",
        email: "marcus@acme.corp",
        role: "reviewer",
      });
    }
    return Array.from(this.organizations.values());
  }

  public listOrganizations(): Organization[] {
    if (this.organizations.size === 0) {
      this.trackWrite(this.seedDefaultOrganizationsAsync());
    }
    return Array.from(this.organizations.values());
  }

  public inviteMember(
    orgId: string,
    req: InviteMemberRequest,
    invitedByMemberId?: string
  ): OrganizationMember {
    const org = this.organizations.get(orgId);
    if (!org) {
      throw new TenantNotFoundError(`Organization '${orgId}' does not exist`);
    }

    const normalizedEmail = req.email.toLowerCase().trim();
    const orgMembers = this.membersByOrg.get(orgId) ?? new Map();

    for (const existing of orgMembers.values()) {
      if (existing.email.toLowerCase() === normalizedEmail && existing.status !== "removed") {
        throw new MembershipConflictError(
          `Member with email '${normalizedEmail}' already belongs to organization '${org.name}'`
        );
      }
    }

    const memberId = "mem_" + Math.random().toString(36).substring(2, 9) + "_" + Date.now();
    const userId = "usr_" + Math.random().toString(36).substring(2, 9);
    const now = new Date();

    const member: OrganizationMember = {
      id: memberId,
      organizationId: orgId,
      userId,
      email: normalizedEmail,
      name: req.name.trim(),
      role: req.role,
      status: "active",
      tokenVersion: 1,
      invitedByMemberId,
      createdAt: now,
      updatedAt: now,
    };

    orgMembers.set(memberId, member);
    this.membersByOrg.set(orgId, orgMembers);

    this.trackWrite(this.repo.addMember(member));

    return member;
  }

  public async inviteMemberAsync(
    orgId: string,
    req: InviteMemberRequest,
    invitedByMemberId?: string
  ): Promise<OrganizationMember> {
    const member = this.inviteMember(orgId, req, invitedByMemberId);
    try {
      await this.flush();
      return member;
    } catch (err) {
      this.membersByOrg.get(orgId)?.delete(member.id);
      throw err;
    }
  }

  public listMembers(orgId: string): OrganizationMember[] {
    const org = this.organizations.get(orgId);
    if (!org) {
      throw new TenantNotFoundError(`Organization '${orgId}' does not exist`);
    }
    const orgMembers = this.membersByOrg.get(orgId);
    return orgMembers
      ? Array.from(orgMembers.values()).filter((m) => m.status !== "removed")
      : [];
  }

  public getMemberById(orgId: string, memberId: string): OrganizationMember | undefined {
    const orgMembers = this.membersByOrg.get(orgId);
    const member = orgMembers?.get(memberId);
    if (!member || member.status === "removed") return undefined;
    return member;
  }

  public async getMemberByIdFromDb(memberId: string): Promise<OrganizationMember | null> {
    await this.flush();
    const dbMember = await this.repo.findMemberById(memberId);
    if (dbMember) {
      let map = this.membersByOrg.get(dbMember.organizationId);
      if (!map) {
        map = new Map();
        this.membersByOrg.set(dbMember.organizationId, map);
      }
      if (dbMember.status === "removed") {
        map.delete(dbMember.id);
      } else {
        map.set(dbMember.id, dbMember);
      }
    }
    return dbMember;
  }

  public async incrementMemberTokenVersion(memberId: string): Promise<number | null> {
    await this.flush();
    const newVersion = await this.repo.incrementTokenVersion(memberId);
    if (newVersion !== null) {
      for (const membersMap of this.membersByOrg.values()) {
        const cached = membersMap.get(memberId);
        if (cached) {
          cached.tokenVersion = newVersion;
          cached.updatedAt = new Date();
          break;
        }
      }
    }
    return newVersion;
  }

  public updateMemberRole(
    orgId: string,
    memberId: string,
    newRole: MembershipRole
  ): OrganizationMember {
    const org = this.organizations.get(orgId);
    if (!org) {
      throw new TenantNotFoundError(`Organization '${orgId}' does not exist`);
    }

    const orgMembers = this.membersByOrg.get(orgId);
    const member = orgMembers?.get(memberId);
    if (!member || !orgMembers || member.status === "removed") {
      throw new MemberNotFoundError(`Member '${memberId}' not found in organization '${orgId}'`);
    }

    // Safety check: Prevent demoting the last owner
    if (member.role === "owner" && newRole !== "owner") {
      const ownerCount = Array.from(orgMembers.values()).filter(
        (m) => m.role === "owner" && m.status !== "removed"
      ).length;
      if (ownerCount <= 1) {
        throw new TenantOperationForbiddenError(
          "Cannot demote the sole remaining owner of an organization"
        );
      }
    }

    const prevRole = member.role;
    const prevTokenVersion = member.tokenVersion;
    const prevUpdatedAt = member.updatedAt;

    member.role = newRole;
    member.tokenVersion = (member.tokenVersion ?? 1) + 1;
    member.updatedAt = new Date();

    this.trackWrite(this.repo.updateMemberRole(orgId, memberId, newRole));

    return member;
  }

  public async updateMemberRoleAsync(
    orgId: string,
    memberId: string,
    newRole: MembershipRole
  ): Promise<OrganizationMember> {
    const orgMembers = this.membersByOrg.get(orgId);
    const existing = orgMembers?.get(memberId);
    const prevRole = existing?.role;
    const prevTokenVersion = existing?.tokenVersion;
    const prevUpdatedAt = existing?.updatedAt;
    const updated = this.updateMemberRole(orgId, memberId, newRole);
    try {
      await this.flush();
      return updated;
    } catch (err) {
      if (existing && prevRole !== undefined && prevUpdatedAt !== undefined) {
        existing.role = prevRole;
        existing.tokenVersion = prevTokenVersion ?? 1;
        existing.updatedAt = prevUpdatedAt;
      }
      throw err;
    }
  }

  public removeMember(orgId: string, memberId: string): void {
    const org = this.organizations.get(orgId);
    if (!org) {
      throw new TenantNotFoundError(`Organization '${orgId}' does not exist`);
    }

    const orgMembers = this.membersByOrg.get(orgId);
    const member = orgMembers?.get(memberId);
    if (!member || !orgMembers || member.status === "removed") {
      throw new MemberNotFoundError(`Member '${memberId}' not found in organization '${orgId}'`);
    }

    // Safety check: Prevent removing the last owner
    if (member.role === "owner") {
      const ownerCount = Array.from(orgMembers.values()).filter(
        (m) => m.role === "owner" && m.status !== "removed"
      ).length;
      if (ownerCount <= 1) {
        throw new TenantOperationForbiddenError(
          "Cannot remove the sole remaining owner of an organization"
        );
      }
    }

    orgMembers.delete(memberId);

    this.trackWrite(this.repo.removeMember(orgId, memberId));
  }

  public async removeMemberAsync(orgId: string, memberId: string): Promise<void> {
    const orgMembers = this.membersByOrg.get(orgId);
    const snapshot = orgMembers?.get(memberId);
    this.removeMember(orgId, memberId);
    try {
      await this.flush();
    } catch (err) {
      if (snapshot && orgMembers) {
        orgMembers.set(memberId, snapshot);
      }
      throw err;
    }
  }

  private generateSlug(name: string): string {
    const base = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return base || "org-" + Math.random().toString(36).substring(2, 6);
  }
}
