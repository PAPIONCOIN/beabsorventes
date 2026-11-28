import { createServerFn } from "@tanstack/react-start";
import { getSql } from "@/lib/db";
import { clientIp } from "@/lib/security";

export type AccessLog = {
  id: number;
  createdAt: string;
  action: string;
  outcome: string;
  actor: string;
  ip: string;
  detail: string;
};

function clip(value: string, max: number) {
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

export async function recordAccess(input: {
  action: string;
  outcome: "ok" | "falha" | "bloqueio";
  actor?: string;
  detail?: string;
}) {
  try {
    const sql = await getSql();
    await sql`
      create table if not exists access_logs (
        id serial primary key,
        created_at timestamptz not null default now(),
        action text not null,
        outcome text not null,
        actor text not null default '',
        ip text not null default '',
        detail text not null default ''
      )
    `;
    const ip = await clientIp();
    await sql`
      insert into access_logs (action, outcome, actor, ip, detail)
      values (
        ${clip(input.action, 40)},
        ${input.outcome},
        ${clip(input.actor ?? "", 120)},
        ${clip(ip, 80)},
        ${clip(input.detail ?? "", 160)}
      )
    `;
    await sql`delete from access_logs where id < (select max(id) - 400 from access_logs)`;
  } catch (error) {
    console.error("[access] record", error instanceof Error ? error.message : "falha");
  }
}

export const listAccessLogs = createServerFn({ method: "GET" }).handler(async () => {
  const { isAdmin } = await import("@/lib/customers");
  if (!(await isAdmin())) {
    return { ok: false as const, logs: [] as AccessLog[] };
  }
  try {
    const sql = await getSql();
    await sql`
      create table if not exists access_logs (
        id serial primary key,
        created_at timestamptz not null default now(),
        action text not null,
        outcome text not null,
        actor text not null default '',
        ip text not null default '',
        detail text not null default ''
      )
    `;
    const rows = await sql<{
      id: number;
      created_at: string | Date;
      action: string;
      outcome: string;
      actor: string;
      ip: string;
      detail: string;
    }>`
      select id, created_at, action, outcome, actor, ip, detail
      from access_logs
      order by id desc
      limit 80
    `;
    return {
      ok: true as const,
      logs: rows.map((row) => ({
        id: Number(row.id),
        createdAt: typeof row.created_at === "string" ? row.created_at : row.created_at.toISOString(),
        action: row.action,
        outcome: row.outcome,
        actor: row.actor,
        ip: row.ip,
        detail: row.detail,
      })),
    };
  } catch (error) {
    console.error("[access] list", error instanceof Error ? error.message : "falha");
    return { ok: false as const, logs: [] as AccessLog[] };
  }
});
