import { useQuery } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";

type Overview = ApiResponse<typeof api, "getOverview">;
type Status = Overview["statuses"][number];
type Alert = Overview["alertHistory"][number];
type AlertEntry = Alert["entries"][number];

const MONITOR_META = {
  trump: {
    name: "TRUMP · 言论监控",
    color: "var(--trump)",
    impactLabel: "对标的的影响",
  },
  gov: {
    name: "GOV · 州长言论监控",
    color: "var(--gov)",
    impactLabel: "政策信号",
  },
} as const;

// The five governors tracked for AI / data-center statements (name, state,
// X handle). Each governor is monitored per person and has their own
// status row, keyed by `statusKey`.
const GOVERNORS = [
  {
    name: "Gina Hinojosa",
    state: "得克萨斯州",
    handle: "@GinaHinojosaTX",
    statusKey: "gov-hinojosa",
  },
  {
    name: "Keisha Lance Bottoms",
    state: "佐治亚州",
    handle: "@KeishaBottoms",
    statusKey: "gov-bottoms",
  },
  {
    name: "Amy Acton",
    state: "俄亥俄州",
    handle: "@amyactonoh",
    statusKey: "gov-acton",
  },
  {
    name: "Jocelyn Benson",
    state: "密歇根州",
    handle: "@JocelynBenson",
    statusKey: "gov-benson",
  },
  {
    name: "Deb Haaland",
    state: "新墨西哥州",
    handle: "@DebHaalandNM",
    statusKey: "gov-haaland",
  },
] as const;

function fmtDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

function StatusDot({ status }: { status: Status | undefined }) {
  const on = !!status && status.enabled;
  return (
    <span
      aria-hidden
      className="inline-block h-2 w-2 shrink-0 rounded-full"
      style={{
        background: on ? "var(--ok)" : "var(--dim)",
        boxShadow: on ? "0 0 8px var(--ok)" : "none",
      }}
    />
  );
}

function Roster({
  trumpStatus,
  governorStatus,
}: {
  trumpStatus: Status | undefined;
  governorStatus: (statusKey: string) => Status | undefined;
}) {
  return (
    <div
      className="border border-[var(--border)] bg-[var(--surface)] px-4 shadow-[var(--card-shadow)]"
      style={{ borderRadius: "var(--radius)" }}
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 py-3">
        <StatusDot status={trumpStatus} />
        <p className="text-base font-semibold text-[var(--text)]">
          Donald Trump（川普）
        </p>
        <p className="ml-auto text-right text-sm text-[var(--dim)]">
          Truth Social 原帖 · 只收市场相关发言
        </p>
      </div>
      <ul className="divide-y divide-[var(--border)] border-t border-[var(--border)]">
        {GOVERNORS.map((g) => (
          <li
            key={g.handle}
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 py-3"
          >
            <StatusDot status={governorStatus(g.statusKey)} />
            <p className="text-base font-semibold text-[var(--text)]">{g.name}</p>
            <p className="ml-auto text-right text-sm text-[var(--dim)]">
              {g.state} · {g.handle} · AI / 数据中心表态
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

function EntryBlock({
  monitor,
  entry,
}: {
  monitor: "trump" | "gov";
  entry: AlertEntry;
}) {
  const meta = MONITOR_META[monitor];
  return (
    <div className="py-4 first:pt-1 last:pb-0">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-mono text-base font-semibold text-[var(--accent)]">
          {entry.timeText}
        </span>
        {entry.governor && (
          <span className="text-base font-medium text-[var(--text)]">
            {entry.governor}
          </span>
        )}
      </div>
      <p className="mt-3 text-sm font-medium text-[var(--dim)]">核心意思</p>
      <p className="mt-0.5 text-lg leading-relaxed text-[var(--text)]">
        {entry.coreMeaning}
      </p>
      <p className="mt-3.5 text-sm font-medium text-[var(--dim)]">
        {meta.impactLabel}
      </p>
      <p className="mt-0.5 text-lg leading-relaxed text-[var(--text)]">
        {entry.impact}
      </p>
    </div>
  );
}

function AlertCard({ alert }: { alert: Alert }) {
  const meta = MONITOR_META[alert.monitor];
  return (
    <article
      aria-label={`${meta.name}提醒（${fmtDateTime(alert.occurredAt)}）`}
      className="border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[var(--card-shadow)] sm:p-5"
      style={{ borderRadius: "var(--radius)" }}
    >
      <div className="flex items-baseline gap-2">
        <h3 className="text-base font-bold" style={{ color: meta.color }}>
          {meta.name}
        </h3>
        <span className="ml-auto shrink-0 font-mono text-base text-[var(--dim)]">
          {fmtDateTime(alert.occurredAt)}
        </span>
      </div>
      {alert.entries.length > 0 ? (
        <div className="mt-3 flex flex-col divide-y divide-[var(--border)]">
          {alert.entries.map((entry, i) => (
            <EntryBlock key={i} monitor={alert.monitor} entry={entry} />
          ))}
        </div>
      ) : (
        <p className="mt-3 text-base text-[var(--dim)]">
          这条提醒的文本尚未同步。
        </p>
      )}
    </article>
  );
}

export function App() {
  const overview = useQuery({
    queryKey: ["overview"],
    queryFn: () => api.getOverview({}),
    refetchInterval: 30_000,
  });

  const data = overview.data;
  const trumpStatus = data?.statuses.find((s) => s.monitor === "trump");
  // Statuses are stored per person; the legacy group "gov" row is ignored.
  const governorStatus = (statusKey: string): Status | undefined =>
    data?.statuses.find((s) => s.monitor === statusKey);
  // One combined timeline, newest alert first.
  const alerts = [...(data?.alertHistory ?? [])].sort((a, b) => {
    const diff = Date.parse(b.occurredAt) - Date.parse(a.occurredAt);
    return Number.isNaN(diff) || diff === 0 ? b.version - a.version : diff;
  });

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />

      <main className="mx-auto w-full max-w-3xl px-4 pb-10 pt-4">
        {overview.isPending && (
          <p className="py-10 text-center text-base text-[var(--dim)]">
            正在读取监控总览…
          </p>
        )}
        {overview.error && (
          <div className="py-10 text-center">
            <p className="text-base text-[var(--text)]">总览读取失败。</p>
            <button
              type="button"
              aria-label="重试读取总览"
              onClick={() => void overview.refetch()}
              className="mt-3 min-h-11 border border-[var(--border)] bg-[var(--surface)] px-5 py-1.5 text-base font-medium active:opacity-70"
              style={{ borderRadius: "var(--radius)" }}
            >
              重试
            </button>
          </div>
        )}

        {data && (
          <>
            <Roster trumpStatus={trumpStatus} governorStatus={governorStatus} />

            {alerts.length > 0 ? (
              <div className="mt-3.5 flex flex-col gap-3.5">
                {alerts.map((a) => (
                  <AlertCard key={a.id} alert={a} />
                ))}
              </div>
            ) : (
              <p className="py-4 text-base text-[var(--dim)]">
                还没有提醒记录。
              </p>
            )}
          </>
        )}
      </main>
    </div>
  );
}
