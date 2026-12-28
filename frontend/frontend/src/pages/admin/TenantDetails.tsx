import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft, Loader2, Package, Search, Trash2, Users as UsersIcon,
  ShieldCheck, Mail, Globe, Webhook,
} from "lucide-react";
import { api } from "../../lib/api";
import DeleteTenantModal from "./DeleteTenantModal";

interface TenantDetail {
  id: string;
  name: string;
  clientId: string | null;
  customDomain: string | null;
  logoUrl: string | null;
  primaryColor: string | null;
  requireMfa: boolean;
  allowPasskeys: boolean;
  emailFrom: string | null;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpUser: string | null;
  createdAt: string;
  owner: { id: string; email: string; name: string | null } | null;
  _count: { users: number; clients: number; webhooks: number };
}

interface TenantUser {
  id: string;
  email: string;
  name: string | null;
  emailVerified: boolean;
  roles: string[];
  createdAt: string;
}

interface TenantClient {
  clientId: string;
  name: string;
  isPublic: boolean;
  redirectUris: string[];
  createdAt: string;
  owner: { id: string; email: string } | null;
}

const PAGE_SIZE = 20;

function Field({ label, value, mono }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="space-y-1">
      <dt className="text-[11px] uppercase tracking-wider text-white/30">{label}</dt>
      <dd className={`text-sm text-white/80 break-all ${mono ? "font-mono text-xs" : ""}`}>{value ?? <span className="text-white/25">Not set</span>}</dd>
    </div>
  );
}

export default function TenantDetails() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [tenant, setTenant] = useState<TenantDetail | null>(null);
  const [clients, setClients] = useState<TenantClient[]>([]);
  const [users, setUsers] = useState<TenantUser[]>([]);
  const [usersTotal, setUsersTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [usersLoading, setUsersLoading] = useState(false);
  const [error, setError] = useState("");
  const [showDelete, setShowDelete] = useState(false);

  useEffect(() => {
    if (!id) return;
    setIsLoading(true);
    setError("");
    Promise.all([
      api.get(`/auth/admin/tenants/${id}`),
      api.get(`/auth/admin/tenants/${id}/clients`),
    ])
      .then(([t, c]) => {
        setTenant(t.tenant);
        setClients(c.clients || []);
      })
      .catch((err: any) => setError(err?.status === 404 ? "This tenant doesn't exist or was deleted." : err?.message || "Failed to load tenant"))
      .finally(() => setIsLoading(false));
  }, [id]);

  useEffect(() => {
    if (!id) return;
    const handle = setTimeout(() => {
      setUsersLoading(true);
      const params = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE) });
      if (search.trim()) params.set("search", search.trim());
      api.get(`/auth/admin/tenants/${id}/users?${params}`)
        .then((data) => {
          setUsers(data.users || []);
          setUsersTotal(data.total || 0);
        })
        .catch(() => { setUsers([]); setUsersTotal(0); })
        .finally(() => setUsersLoading(false));
    }, search ? 300 : 0);
    return () => clearTimeout(handle);
  }, [id, page, search]);

  if (isLoading) {
    return (
      <div className="h-[60vh] flex flex-col items-center justify-center gap-4 text-white/20">
        <Loader2 className="w-8 h-8 animate-spin text-cyan-400" />
        <p className="text-sm font-medium">Loading tenant...</p>
      </div>
    );
  }

  if (error || !tenant) {
    return (
      <div className="space-y-4 animate-fade-in">
        <Link to="/admin/tenants" className="inline-flex items-center gap-2 text-sm text-white/50 hover:text-white">
          <ArrowLeft className="w-4 h-4" /> Back to tenants
        </Link>
        <div className="glass-card p-6 text-sm text-red-200 border border-red-500/20">{error || "Tenant not found"}</div>
      </div>
    );
  }

  const totalPages = Math.max(1, Math.ceil(usersTotal / PAGE_SIZE));

  return (
    <div className="space-y-6 animate-fade-in">
      <Link to="/admin/tenants" className="inline-flex items-center gap-2 text-sm text-white/50 hover:text-white">
        <ArrowLeft className="w-4 h-4" /> Back to tenants
      </Link>

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          {tenant.logoUrl ? (
            <img src={tenant.logoUrl} alt="" className="w-12 h-12 rounded-xl object-cover border border-white/10" />
          ) : (
            <div
              className="w-12 h-12 rounded-xl bg-violet-500/10 text-violet-400 flex items-center justify-center text-lg font-bold border border-violet-500/20"
              style={tenant.primaryColor ? { color: tenant.primaryColor, borderColor: `${tenant.primaryColor}55` } : undefined}
            >
              {tenant.name.charAt(0)}
            </div>
          )}
          <div>
            <h1 className="text-2xl font-bold text-white" style={{ fontFamily: "'Outfit', sans-serif" }}>{tenant.name}</h1>
            <p className="text-xs font-mono text-white/40">{tenant.clientId}</p>
          </div>
        </div>
        <button
          onClick={() => setShowDelete(true)}
          className="flex items-center gap-2 px-4 py-2 rounded-xl border border-red-500/20 bg-red-500/5 text-red-400 text-sm font-medium hover:bg-red-500/10 hover:border-red-500/30 transition-all"
        >
          <Trash2 className="w-4 h-4" /> Delete tenant
        </button>
      </div>

      {/* Counts */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {[
          { label: "Users", value: tenant._count.users, icon: UsersIcon },
          { label: "Applications", value: tenant._count.clients, icon: Package },
          { label: "Webhook endpoints", value: tenant._count.webhooks, icon: Webhook },
        ].map(({ label, value, icon: Icon }) => (
          <div key={label} className="glass-card p-4 flex items-center gap-3">
            <Icon className="w-5 h-5 text-cyan-400/70" />
            <div>
              <p className="text-xl font-bold text-white">{value}</p>
              <p className="text-xs text-white/40">{label}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Info */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <section className="glass-card p-5 space-y-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white"><Globe className="w-4 h-4 text-white/40" /> Organization</h2>
          <dl className="space-y-3">
            <Field label="Tenant ID" value={tenant.id} mono />
            <Field label="Custom domain" value={tenant.customDomain} />
            <Field label="Owner" value={tenant.owner ? tenant.owner.email : null} />
            <Field label="Created" value={new Date(tenant.createdAt).toLocaleString()} />
          </dl>
        </section>
        <section className="glass-card p-5 space-y-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white"><ShieldCheck className="w-4 h-4 text-white/40" /> Security and branding</h2>
          <dl className="space-y-3">
            <Field label="MFA required" value={tenant.requireMfa ? "Yes" : "No"} />
            <Field label="Passkeys allowed" value={tenant.allowPasskeys ? "Yes" : "No"} />
            <Field
              label="Primary color"
              value={tenant.primaryColor ? (
                <span className="inline-flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full border border-white/20" style={{ background: tenant.primaryColor }} />
                  {tenant.primaryColor}
                </span>
              ) : null}
            />
            <Field label="Logo URL" value={tenant.logoUrl} />
          </dl>
        </section>
        <section className="glass-card p-5 space-y-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white"><Mail className="w-4 h-4 text-white/40" /> Email</h2>
          <dl className="space-y-3">
            <Field label="From address" value={tenant.emailFrom} />
            <Field label="SMTP host" value={tenant.smtpHost ? `${tenant.smtpHost}${tenant.smtpPort ? `:${tenant.smtpPort}` : ""}` : null} />
            <Field label="SMTP user" value={tenant.smtpUser} />
          </dl>
        </section>
      </div>

      {/* Applications */}
      <section className="glass-card overflow-hidden">
        <div className="px-5 py-4 border-b border-white/5">
          <h2 className="text-sm font-semibold text-white">Applications ({clients.length})</h2>
        </div>
        {clients.length === 0 ? (
          <p className="px-5 py-6 text-sm text-white/40">No applications belong to this tenant.</p>
        ) : (
          <div className="data-table-container border-0 rounded-none bg-transparent">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Client ID</th>
                  <th>Type</th>
                  <th>Redirect URIs</th>
                  <th>Owner</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {clients.map((c) => (
                  <tr key={c.clientId}>
                    <td className="font-medium text-white">{c.name}</td>
                    <td className="font-mono text-[10px] text-white/40">{c.clientId}</td>
                    <td className="text-xs text-white/60">{c.isPublic ? "Public (SPA)" : "Confidential"}</td>
                    <td className="text-xs text-white/50">
                      {c.redirectUris.length === 0 ? "None" : c.redirectUris.map((u) => <div key={u} className="font-mono text-[10px] break-all">{u}</div>)}
                    </td>
                    <td className="text-xs text-white/50">{c.owner?.email ?? "None"}</td>
                    <td className="text-xs text-white/40">{new Date(c.createdAt).toLocaleDateString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Users */}
      <section className="glass-card overflow-hidden">
        <div className="px-5 py-4 border-b border-white/5 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-white">Users ({usersTotal})</h2>
          <div className="relative w-full max-w-xs group">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/20 group-focus-within:text-cyan-400 transition-colors" />
            <input
              type="text"
              placeholder="Search by email..."
              className="input-field pl-10"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            />
          </div>
        </div>
        {usersLoading && users.length === 0 ? (
          <div className="px-5 py-6 flex items-center gap-2 text-sm text-white/40"><Loader2 className="w-4 h-4 animate-spin" /> Loading users...</div>
        ) : users.length === 0 ? (
          <p className="px-5 py-6 text-sm text-white/40">{search ? "No users match that search." : "No users belong to this tenant."}</p>
        ) : (
          <div className="data-table-container border-0 rounded-none bg-transparent">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Name</th>
                  <th>Verified</th>
                  <th>Roles</th>
                  <th>Joined</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="text-white">{u.email}</td>
                    <td className="text-xs text-white/60">{u.name ?? ""}</td>
                    <td className="text-xs">{u.emailVerified ? <span className="text-emerald-400">Yes</span> : <span className="text-white/40">No</span>}</td>
                    <td className="text-xs text-white/60">{u.roles.join(", ")}</td>
                    <td className="text-xs text-white/40">{new Date(u.createdAt).toLocaleDateString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {totalPages > 1 && (
          <div className="px-5 py-3 border-t border-white/5 flex items-center justify-between text-xs text-white/50">
            <span>Page {page} of {totalPages}</span>
            <div className="flex gap-2">
              <button className="btn-secondary !w-auto px-3 py-1.5" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
              <button className="btn-secondary !w-auto px-3 py-1.5" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</button>
            </div>
          </div>
        )}
      </section>

      {showDelete && (
        <DeleteTenantModal
          tenant={{ id: tenant.id, name: tenant.name, users: tenant._count.users, clients: tenant._count.clients }}
          onClose={() => setShowDelete(false)}
          onDeleted={() => navigate("/admin/tenants", { replace: true })}
        />
      )}
    </div>
  );
}
