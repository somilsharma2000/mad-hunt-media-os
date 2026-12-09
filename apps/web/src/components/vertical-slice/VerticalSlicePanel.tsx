"use client";
// R27-A vertical slice panel: client -> project -> task -> submit ->
// client approval of the EXACT version -> ticket from approval/task.
// Persisted truth only: every list and every success message comes
// from a validated API response. When the API is unconfigured the
// panel says "Not sent / setup pending", disables every write with a
// visible reason, and fires zero fetches — no local/demo success.
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { isApiConfigured } from "@/lib/api/client";
import { getCurrentIdentity } from "@/lib/api/auth";
import {
  ClientApprovalDecision, type ApprovalDecision,
} from "./ClientApprovalDecision";
import type { ApiResult } from "@/lib/api/contracts";
import {
  addSliceTicketMessage, assignSliceTask, createSliceApproval,
  createSliceClient, createSliceProject, createSliceTask,
  createTicketFromApproval, createTicketFromTask, decideSliceApproval,
  getSliceApprovalOutcome, getSliceTicket, listSliceApprovals,
  listSliceClients, listSliceProjects, listSliceTasks,
  listSliceTicketMessages, listSliceTickets, submitSliceApprovalVersion,
  transitionSliceClient, transitionSliceTask, transitionSliceTicket,
  type SliceApproval, type SliceClient, type SliceProject,
  type SliceTask, type SliceTicket, type SliceTicketMessage,
} from "@/lib/api/vertical-slice";

const MODULES = ["SEO", "DESIGN", "SHOOT", "CONTENT", "ADS", "WEBSITE",
  "BRANDING", "CRM", "PROJECTS", "APPROVALS", "REPORTS", "TICKETS"];
const newKey = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;

type Notice = { kind: "ok" | "pending" | "error"; text: string } | null;

export function VerticalSlicePanel() {
  const configured = isApiConfigured();
  const [clients, setClients] = useState<SliceClient[]>([]);
  const [projects, setProjects] = useState<SliceProject[]>([]);
  const [tasks, setTasks] = useState<SliceTask[]>([]);
  const [approvals, setApprovals] = useState<SliceApproval[]>([]);
  const [tickets, setTickets] = useState<SliceTicket[]>([]);
  const [messages, setMessages] = useState<SliceTicketMessage[]>([]);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // One idempotency key per user intent: stable across a retry of the
  // same form contents, rotated when the contents change or succeed.
  const keysRef = useRef<Record<string, string>>({});
  const keyFor = (form: string): string =>
    (keysRef.current[form] ??= newKey());
  const rotateKey = (form: string) => { keysRef.current[form] = newKey(); };

  // form state
  const [clientName, setClientName] = useState("");
  const [projectClientId, setProjectClientId] = useState("");
  const [projectTitle, setProjectTitle] = useState("");
  const [taskProjectId, setTaskProjectId] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [taskBrief, setTaskBrief] = useState("");
  const [taskPriority, setTaskPriority] = useState("MEDIUM");
  const [taskModule, setTaskModule] = useState("DESIGN");
  const [taskAssignee, setTaskAssignee] = useState("");
  const [assignTaskId, setAssignTaskId] = useState("");
  const [assignUserId, setAssignUserId] = useState("");
  const [approvalTaskId, setApprovalTaskId] = useState("");
  const [approvalTitle, setApprovalTitle] = useState("");
  const [approvalFileId, setApprovalFileId] = useState("");
  const [approvalFileVersion, setApprovalFileVersion] = useState("1");
  const [approvalSha, setApprovalSha] = useState("");
  const [approverId, setApproverId] = useState("");
  const [resubmitApprovalId, setResubmitApprovalId] = useState("");
  const [resubmitSha, setResubmitSha] = useState("");
  const [identityUserId, setIdentityUserId] = useState<string | null>(null);
  const [selectedTicketId, setSelectedTicketId] = useState("");
  const [messageBody, setMessageBody] = useState("");

  const report = useCallback(<T,>(
    res: ApiResult<T>, okText: (data: T) => string,
  ): T | null => {
    if (res.status === "ok") {
      setNotice({ kind: "ok", text: okText(res.data) });
      return res.data;
    }
    if (res.status === "setup_pending") {
      setNotice({ kind: "pending", text: `Not sent — setup pending. ${res.message}` });
      return null;
    }
    setNotice({ kind: "error", text: `${res.message} Nothing was confirmed.` });
    return null;
  }, []);

  // Fetch (no state writes) is split from apply (state writes) so the
  // mount effect subscribes to the external API and applies the result
  // in the promise callback, with cancellation on unmount.
  const fetchSnapshot = useCallback(async () => {
    if (!configured) return null;
    const [c, p, t, a, tk, identity] = await Promise.all([
      listSliceClients(), listSliceProjects(), listSliceTasks(),
      listSliceApprovals(), listSliceTickets(), getCurrentIdentity(),
    ]);
    return { c, p, t, a, tk, identity };
  }, [configured]);

  const applySnapshot = useCallback((
    snapshot: NonNullable<Awaited<ReturnType<typeof fetchSnapshot>>>,
  ) => {
    const { c, p, t, a, tk, identity } = snapshot;
    // Server-derived identity for the maker/approver gate; unknown
    // identity blocks decisions in the UI (server re-enforces anyway).
    setIdentityUserId(identity.status === "ok" ? identity.data.userId : null);
    const failed: string[] = [];
    if (c.status === "ok") setClients(c.data); else failed.push("clients");
    if (p.status === "ok") setProjects(p.data); else failed.push("projects");
    if (t.status === "ok") setTasks(t.data); else failed.push("tasks");
    if (a.status === "ok") setApprovals(a.data); else failed.push("approvals");
    if (tk.status === "ok") setTickets(tk.data); else failed.push("tickets");
    if (failed.length)
      setNotice({ kind: "error", text: `Could not load: ${failed.join(", ")}. Shown lists may be incomplete — nothing was invented.` });
  }, []);

  const reload = useCallback(async () => {
    const snapshot = await fetchSnapshot();
    if (snapshot) applySnapshot(snapshot);
  }, [fetchSnapshot, applySnapshot]);

  useEffect(() => {
    let cancelled = false;
    void fetchSnapshot().then((snapshot) => {
      if (!cancelled && snapshot) applySnapshot(snapshot);
    });
    return () => { cancelled = true; };
  }, [fetchSnapshot, applySnapshot]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try { await fn(); } finally { setBusy(null); }
  };
  const writeReason = configured ? undefined
    : "Not sent — setup pending: no API is configured for this deployment.";

  const openTicket = async (id: string) => {
    setSelectedTicketId(id);
    if (!id) { setMessages([]); return; }
    const [detail, msgs] = await Promise.all([
      getSliceTicket(id), listSliceTicketMessages(id),
    ]);
    if (detail.status === "ok")
      setTickets((rows) => rows.map((r) => (r.id === id ? detail.data : r)));
    if (msgs.status === "ok") setMessages(msgs.data);
    else report(msgs, () => "");
  };

  const approvalTask = tasks.find((t) => t.id === approvalTaskId);
  const resubmitApproval = approvals.find((a) => a.id === resubmitApprovalId);

  return (
    <div style={{ display: "grid", gap: 20 }}>
      <header>
        {/* h1 lives in RouteShell topbar (R31-B). */}
        <p>Client → task → submit → client approval of the exact version → ticket.
          Every row below is server-persisted truth; nothing here is demo data.</p>
        {!configured ? (
          <p role="status"><strong>Not sent — setup pending.</strong> No API is
            configured for this deployment, so nothing entered here is saved or sent.</p>
        ) : null}
        {notice ? (
          <p role="status" data-kind={notice.kind}><strong>
            {notice.kind === "ok" ? "Server confirmed: " : notice.kind === "pending" ? "" : "Failed: "}
          </strong>{notice.text}</p>
        ) : null}
        <Button onClick={() => void reload()} disabledReason={writeReason}
          pending={busy === "reload"}>Reload from server</Button>
      </header>

      <section className="mh-card" aria-label="Clients">
        <h2>1. Client</h2>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-client-name">Client name</label>
          <input id="vs-client-name" className="mh-input" value={clientName}
            onChange={(e) => { setClientName(e.target.value); rotateKey("client"); }} />
        </div>
        <Button variant="primary" disabledReason={writeReason}
          pending={busy === "client"} pendingLabel="Creating client…"
          onClick={() => void run("client", async () => {
            const data = report(await createSliceClient({
              name: clientName.trim(), idempotencyKey: keyFor("client"),
            }), (d) => `client "${d.name}" created (${d.status}).`);
            if (data) { setClientName(""); rotateKey("client"); await reload(); }
          })}>Create client</Button>
        <ul>
          {clients.map((c) => (
            <li key={c.id}>{c.name} — {c.status}{" "}
              {c.status === "SETUP_PENDING" ? (
                <Button disabledReason={writeReason} pending={busy === `ct-${c.id}`}
                  onClick={() => void run(`ct-${c.id}`, async () => {
                    const data = report(await transitionSliceClient(c.id, "ONBOARDING"),
                      (d) => `client "${d.name}" moved to ${d.status}.`);
                    if (data) await reload();
                  })}>Start onboarding</Button>
              ) : null}
            </li>
          ))}
        </ul>
        {configured && clients.length === 0 ? <p>No clients returned by the server for your scope.</p> : null}
      </section>

      <section className="mh-card" aria-label="Projects">
        <h2>2. Project</h2>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-project-client">Client</label>
          <select id="vs-project-client" className="mh-input" value={projectClientId}
            onChange={(e) => { setProjectClientId(e.target.value); rotateKey("project"); }}>
            <option value="">Select client…</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-project-title">Project title</label>
          <input id="vs-project-title" className="mh-input" value={projectTitle}
            onChange={(e) => { setProjectTitle(e.target.value); rotateKey("project"); }} />
        </div>
        <Button variant="primary" disabledReason={writeReason}
          pending={busy === "project"} pendingLabel="Creating project…"
          onClick={() => void run("project", async () => {
            const data = report(await createSliceProject({
              clientId: projectClientId, title: projectTitle.trim(),
              idempotencyKey: keyFor("project"),
            }), (d) => `project "${d.title}" created (${d.status}).`);
            if (data) { setProjectTitle(""); rotateKey("project"); await reload(); }
          })}>Create project</Button>
        <ul>{projects.map((p) => <li key={p.id}>{p.title} — {p.status}</li>)}</ul>
      </section>

      <section className="mh-card" aria-label="Tasks">
        <h2>3. Task</h2>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-task-project">Project</label>
          <select id="vs-task-project" className="mh-input" value={taskProjectId}
            onChange={(e) => { setTaskProjectId(e.target.value); rotateKey("task"); }}>
            <option value="">Select project…</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
        </div>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-task-title">Task title</label>
          <input id="vs-task-title" className="mh-input" value={taskTitle}
            onChange={(e) => { setTaskTitle(e.target.value); rotateKey("task"); }} />
        </div>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-task-brief">Brief (what done looks like)</label>
          <textarea id="vs-task-brief" className="mh-input mh-textarea" value={taskBrief}
            onChange={(e) => { setTaskBrief(e.target.value); rotateKey("task"); }} />
        </div>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-task-priority">Priority</label>
          <select id="vs-task-priority" className="mh-input" value={taskPriority}
            onChange={(e) => { setTaskPriority(e.target.value); rotateKey("task"); }}>
            {["LOW", "MEDIUM", "HIGH", "URGENT"].map((p) => <option key={p}>{p}</option>)}
          </select>
        </div>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-task-module">Module</label>
          <select id="vs-task-module" className="mh-input" value={taskModule}
            onChange={(e) => { setTaskModule(e.target.value); rotateKey("task"); }}>
            {MODULES.map((m) => <option key={m}>{m}</option>)}
          </select>
        </div>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-task-assignee">Assignee user ID (optional)</label>
          <input id="vs-task-assignee" className="mh-input" value={taskAssignee}
            onChange={(e) => { setTaskAssignee(e.target.value); rotateKey("task"); }} />
        </div>
        <Button variant="primary" disabledReason={writeReason}
          pending={busy === "task"} pendingLabel="Creating task…"
          onClick={() => void run("task", async () => {
            const data = report(await createSliceTask({
              projectId: taskProjectId, title: taskTitle.trim(),
              brief: taskBrief.trim(), priority: taskPriority, module: taskModule,
              ...(taskAssignee.trim() ? { assigneeId: taskAssignee.trim() } : {}),
              idempotencyKey: keyFor("task"),
            }), (d) => `task "${d.title}" created (${d.status}).`);
            if (data) { setTaskTitle(""); setTaskBrief(""); rotateKey("task"); await reload(); }
          })}>Create task</Button>

        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-assign-task">Assign task</label>
          <select id="vs-assign-task" className="mh-input" value={assignTaskId}
            onChange={(e) => setAssignTaskId(e.target.value)}>
            <option value="">Select task…</option>
            {tasks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </select>
        </div>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-assign-user">Assignee user ID</label>
          <input id="vs-assign-user" className="mh-input" value={assignUserId}
            onChange={(e) => setAssignUserId(e.target.value)} />
        </div>
        <Button disabledReason={writeReason} pending={busy === "assign"}
          onClick={() => void run("assign", async () => {
            const data = report(await assignSliceTask(assignTaskId, assignUserId.trim()),
              (d) => `task "${d.title}" assigned.`);
            if (data) await reload();
          })}>Assign</Button>

        <ul>
          {tasks.map((t) => (
            <li key={t.id}>
              {t.title} — {t.status}{t.assigneeId ? ` · assignee ${t.assigneeId}` : " · unassigned"}{" "}
              {t.status === "TODO" ? (
                <Button disabledReason={writeReason} pending={busy === `tt-${t.id}`}
                  onClick={() => void run(`tt-${t.id}`, async () => {
                    if (report(await transitionSliceTask(t.id, "IN_PROGRESS"),
                      (d) => `task "${d.title}" is ${d.status}.`)) await reload();
                  })}>Start</Button>
              ) : null}
              {t.status === "IN_PROGRESS" ? (
                <Button disabledReason={writeReason} pending={busy === `tt-${t.id}`}
                  onClick={() => void run(`tt-${t.id}`, async () => {
                    if (report(await transitionSliceTask(t.id, "IN_REVIEW"),
                      (d) => `task "${d.title}" submitted for review (${d.status}).`)) await reload();
                  })}>Submit for review</Button>
              ) : null}{" "}
              <Button disabledReason={writeReason} pending={busy === `tk-${t.id}`}
                onClick={() => void run(`tk-${t.id}`, async () => {
                  const data = report(await createTicketFromTask(t.id, {
                    idempotencyKey: keyFor(`ticket-task-${t.id}`),
                  }), (d) => `ticket "${d.title}" created (${d.status}).`);
                  if (data) { rotateKey(`ticket-task-${t.id}`); await reload(); }
                })}>Raise ticket from task</Button>
            </li>
          ))}
        </ul>
        {configured && tasks.length === 0 ? <p>No tasks returned by the server for your scope.</p> : null}
      </section>

      <section className="mh-card" aria-label="Approvals">
        <h2>4. Submit for client approval (exact version)</h2>
        <p>The artefact file ID and its sha256 bind the exact bytes. The named
          approver decides that version only; a client decider must be an
          OWNER/APPROVER contact, and the maker can never approve their own work.
          File upload/preview is setup-pending — IDs come from the files surface.</p>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-approval-task">Task</label>
          <select id="vs-approval-task" className="mh-input" value={approvalTaskId}
            onChange={(e) => { setApprovalTaskId(e.target.value); rotateKey("approval"); }}>
            <option value="">Select task…</option>
            {tasks.map((t) => <option key={t.id} value={t.id}>{t.title} ({t.status})</option>)}
          </select>
        </div>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-approval-title">Approval title</label>
          <input id="vs-approval-title" className="mh-input" value={approvalTitle}
            onChange={(e) => { setApprovalTitle(e.target.value); rotateKey("approval"); }} />
        </div>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-approval-file">Artefact file ID</label>
          <input id="vs-approval-file" className="mh-input" value={approvalFileId}
            onChange={(e) => { setApprovalFileId(e.target.value); rotateKey("approval"); }} />
        </div>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-approval-file-version">File version</label>
          <input id="vs-approval-file-version" className="mh-input" inputMode="numeric"
            value={approvalFileVersion}
            onChange={(e) => { setApprovalFileVersion(e.target.value); rotateKey("approval"); }} />
        </div>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-approval-sha">Artefact sha256 (64 hex)</label>
          <input id="vs-approval-sha" className="mh-input" value={approvalSha}
            onChange={(e) => { setApprovalSha(e.target.value); rotateKey("approval"); }} />
        </div>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-approver">Named approver user ID</label>
          <input id="vs-approver" className="mh-input" value={approverId}
            onChange={(e) => { setApproverId(e.target.value); rotateKey("approval"); }} />
        </div>
        <Button variant="primary" disabledReason={writeReason}
          pending={busy === "approval"} pendingLabel="Submitting…"
          onClick={() => void run("approval", async () => {
            if (!approvalTask) {
              setNotice({ kind: "error", text: "Select a task first — nothing was sent." });
              return;
            }
            const data = report(await createSliceApproval({
              clientId: approvalTask.clientId, subjectType: "task",
              subjectId: approvalTask.id, title: approvalTitle.trim(),
              artefactSha256: approvalSha.trim(), fileId: approvalFileId.trim(),
              fileVersion: Number(approvalFileVersion) || 1,
              assignedApproverId: approverId.trim(),
              idempotencyKey: keyFor("approval"),
            }), (d) => `approval "${d.title}" submitted at exact version v${d.version} (${d.status}).`);
            if (data) { rotateKey("approval"); await reload(); }
          })}>Submit for approval</Button>

        <ul>
          {approvals.map((a) => (
            <li key={a.id} style={{ display: "grid", gap: 12, marginBottom: 20 }}>
              <strong>{a.title || "(untitled)"}</strong>
              <ClientApprovalDecision
                approval={a}
                apiConfigured={configured}
                identityUserId={identityUserId}
                busyDecision={
                  busy?.startsWith(`decide-${a.id}-`)
                    ? (busy.slice(`decide-${a.id}-`.length) as ApprovalDecision)
                    : null
                }
                onDecide={(decision, note) => void run(`decide-${a.id}-${decision}`, async () => {
                  const data = report(await decideSliceApproval(a.id, {
                    decision, expectedVersion: a.version,
                    expectedRevision: a.revision,
                    decisionNote: note || undefined,
                    idempotencyKey: keyFor(`decide-${a.id}-${a.version}-${a.revision}`),
                  }), (d) => `approval v${d.version} is ${d.status}.`);
                  if (data) await reload();
                })}
              />
              <Button disabledReason={writeReason} pending={busy === `outcome-${a.id}`}
                onClick={() => void run(`outcome-${a.id}`, async () => {
                  report(await getSliceApprovalOutcome(a.id),
                    (d) => `outcome for v${d.version}: ${d.status}, next: ${d.nextAction}` +
                      (d.decisionNote ? ` — ${d.decisionNote}` : ""));
                })}>Maker outcome</Button>{" "}
              <Button disabledReason={writeReason} pending={busy === `tk-${a.id}`}
                onClick={() => void run(`tk-${a.id}`, async () => {
                  const data = report(await createTicketFromApproval(a.id, {
                    idempotencyKey: keyFor(`ticket-approval-${a.id}`),
                  }), (d) => `ticket "${d.title}" created (${d.status}).`);
                  if (data) { rotateKey(`ticket-approval-${a.id}`); await reload(); }
                })}>Raise ticket from approval</Button>
            </li>
          ))}
        </ul>
        {configured && approvals.length === 0 ? <p>No approvals returned by the server for your scope.</p> : null}

        <h3>Submit a new exact version</h3>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-resubmit-approval">Approval</label>
          <select id="vs-resubmit-approval" className="mh-input" value={resubmitApprovalId}
            onChange={(e) => { setResubmitApprovalId(e.target.value); rotateKey("resubmit"); }}>
            <option value="">Select approval…</option>
            {approvals.map((a) => (
              <option key={a.id} value={a.id}>{a.title} (v{a.version}, {a.status})</option>
            ))}
          </select>
        </div>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="vs-resubmit-sha">New artefact sha256 (64 hex)</label>
          <input id="vs-resubmit-sha" className="mh-input" value={resubmitSha}
            onChange={(e) => { setResubmitSha(e.target.value); rotateKey("resubmit"); }} />
        </div>
        <Button disabledReason={writeReason} pending={busy === "resubmit"}
          pendingLabel="Submitting new version…"
          onClick={() => void run("resubmit", async () => {
            if (!resubmitApproval) {
              setNotice({ kind: "error", text: "Select an approval first — nothing was sent." });
              return;
            }
            const data = report(await submitSliceApprovalVersion(resubmitApproval.id, {
              sha256: resubmitSha.trim(), fileVersion: resubmitApproval.version + 1,
              expectedRevision: resubmitApproval.revision,
              idempotencyKey: keyFor("resubmit"),
            }), (d) => `approval resubmitted at exact version v${d.version} (${d.status}).`);
            if (data) { setResubmitSha(""); rotateKey("resubmit"); await reload(); }
          })}>Submit new version</Button>
      </section>

      <section className="mh-card" aria-label="Tickets">
        <h2>5. Tickets</h2>
        <ul>
          {tickets.map((t) => (
            <li key={t.id}>
              {t.title} — {t.status} ({t.priority})
              {t.category ? ` · linked ${t.category}` : ""}{" "}
              <Button disabledReason={writeReason} onClick={() => void openTicket(t.id)}>
                Open</Button>{" "}
              {t.status === "OPEN" ? (
                <Button disabledReason={writeReason} pending={busy === `tktr-${t.id}`}
                  onClick={() => void run(`tktr-${t.id}`, async () => {
                    if (report(await transitionSliceTicket(t.id, "IN_PROGRESS"),
                      (d) => `ticket "${d.title}" is ${d.status}.`)) await reload();
                  })}>Start</Button>
              ) : null}
              {t.status === "IN_PROGRESS" ? (
                <Button disabledReason={writeReason} pending={busy === `tktr-${t.id}`}
                  onClick={() => void run(`tktr-${t.id}`, async () => {
                    if (report(await transitionSliceTicket(t.id, "RESOLVED"),
                      (d) => `ticket "${d.title}" is ${d.status}.`)) await reload();
                  })}>Resolve</Button>
              ) : null}
            </li>
          ))}
        </ul>
        {configured && tickets.length === 0 ? <p>No tickets returned by the server for your scope.</p> : null}
        {selectedTicketId ? (
          <>
            <h3>Messages</h3>
            <ul>
              {messages.map((m) => (
                <li key={m.id}>{m.internal ? "[internal] " : ""}{m.body} — {m.authorId}</li>
              ))}
            </ul>
            <div className="mh-field">
              <label className="mh-field-label" htmlFor="vs-message">Add message</label>
              <textarea id="vs-message" className="mh-input mh-textarea" value={messageBody}
                onChange={(e) => { setMessageBody(e.target.value); rotateKey("message"); }} />
            </div>
            <Button variant="primary" disabledReason={writeReason}
              pending={busy === "message"} pendingLabel="Sending…"
              onClick={() => void run("message", async () => {
                const data = report(await addSliceTicketMessage(selectedTicketId, {
                  body: messageBody.trim(), idempotencyKey: keyFor("message"),
                }), () => "message saved on the ticket.");
                if (data) {
                  setMessageBody(""); rotateKey("message");
                  await openTicket(selectedTicketId);
                }
              })}>Send message</Button>
          </>
        ) : null}
      </section>
    </div>
  );
}
