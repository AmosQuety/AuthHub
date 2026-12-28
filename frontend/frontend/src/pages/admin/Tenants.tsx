import { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { 
  Globe, Plus, Search, Filter, ArrowUpRight, 
  Loader2, MoreHorizontal, Shield, Users as UsersIcon,
  Package, Eye, Trash2
} from "lucide-react";
import { api } from "../../lib/api";
import DeleteTenantModal from "./DeleteTenantModal";

interface Tenant {
  id: string;
  name: string;
  clientId: string;
  createdAt: string;
  _count: {
    users: number;
    clients: number;
  };
}

export default function Tenants() {
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const [createForm, setCreateForm] = useState({ name: "", customDomain: "", logoUrl: "", primaryColor: "" });
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  // The table sits in an overflow-hidden card, so the menu is placed with
  // fixed coordinates taken from its button rather than inside the row.
  const [menuPos, setMenuPos] = useState<{ top: number; right: number } | null>(null);
  const [tenantToDelete, setTenantToDelete] = useState<Tenant | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    fetchTenants();
  }, []);

  // Close the row menu on an outside click or Escape.
  useEffect(() => {
    if (!openMenuId) return;
    const onPointer = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpenMenuId(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpenMenuId(null); };
    const onScroll = () => setOpenMenuId(null);
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [openMenuId]);

  const openTenant = (id: string) => navigate(`/admin/tenants/${id}`);

  const fetchTenants = async () => {
    try {
      const data = await api.get("/auth/admin/tenants");
      setTenants(data.tenants || []);
    } catch (err) {
      console.error("Failed to fetch tenants", err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleCreateTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsCreating(true);
    setCreateError("");

    try {
      const data = await api.post("/auth/admin/tenants", {
        name: createForm.name.trim(),
        customDomain: createForm.customDomain.trim() || undefined,
        logoUrl: createForm.logoUrl.trim() || undefined,
        primaryColor: createForm.primaryColor.trim() || undefined,
      });

      setTenants((current) => [{
        id: data.tenant.id,
        name: data.tenant.name,
        clientId: data.tenant.clientId,
        createdAt: data.tenant.createdAt || new Date().toISOString(),
        _count: { users: 0, clients: 0 },
      }, ...current]);

      setCreateForm({ name: "", customDomain: "", logoUrl: "", primaryColor: "" });
      setShowCreateModal(false);
    } catch (err: any) {
      setCreateError(err?.message || "Failed to create tenant");
    } finally {
      setIsCreating(false);
    }
  };

  const filteredTenants = tenants.filter(t => 
    t.name.toLowerCase().includes(search.toLowerCase()) || 
    (t.clientId || "").toLowerCase().includes(search.toLowerCase())
  );

  if (isLoading) {
    return (
      <div className="h-[60vh] flex flex-col items-center justify-center gap-4 text-white/20">
        <Loader2 className="w-8 h-8 animate-spin text-cyan-400" />
        <p className="text-sm font-medium">Loading organizations...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white mb-1" style={{ fontFamily: "'Outfit', sans-serif" }}>Tenants</h1>
          <p className="text-sm text-white/50">{tenants.length} total organizations registered</p>
        </div>
        <button onClick={() => setShowCreateModal(true)} className="btn-primary flex items-center gap-2 !w-auto px-6">
          <Plus className="w-4 h-4" /> Create Tenant
        </button>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-md group">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/20 group-focus-within:text-cyan-400 transition-colors" />
          <input 
            type="text" 
            placeholder="Search organizations..." 
            className="input-field pl-10"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <button className="p-2.5 rounded-xl bg-white/[0.02] border border-white/5 text-white/40 hover:text-white hover:bg-white/[0.05] transition-all">
          <Filter className="w-4 h-4" />
        </button>
      </div>

      {/* Table */}
      <div className="glass-card overflow-hidden">
        <div className="data-table-container border-0 rounded-none bg-transparent">
          <table className="data-table">
            <thead>
              <tr>
                <th>Organization</th>
                <th>Client ID</th>
                <th>Users</th>
                <th>Apps</th>
                <th>Status</th>
                <th>Created</th>
                <th className="w-10"></th>
              </tr>
            </thead>
            <tbody>
              {filteredTenants.map((t) => (
                <tr
                  key={t.id}
                  className="group cursor-pointer"
                  tabIndex={0}
                  onClick={() => openTenant(t.id)}
                  onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) openTenant(t.id); }}
                >
                  <td>
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-violet-500/10 text-violet-400 flex items-center justify-center text-xs font-bold border border-violet-500/20">
                        {t.name.charAt(0)}
                      </div>
                      <span className="font-medium text-white group-hover:text-cyan-400 transition-colors">{t.name}</span>
                    </div>
                  </td>
                  <td className="font-mono text-[10px] text-white/40">{t.clientId}</td>
                  <td>
                    <div className="flex items-center gap-2 text-xs text-white/70">
                      <UsersIcon className="w-3 h-3 opacity-30" /> {t._count.users}
                    </div>
                  </td>
                  <td>
                    <div className="flex items-center gap-2 text-xs text-white/70">
                      <Package className="w-3 h-3 opacity-30" /> {t._count.clients}
                    </div>
                  </td>
                  <td>
                    <span className="status-dot status-active">ACTIVE</span>
                  </td>
                  <td className="text-xs text-white/40">
                    {new Date(t.createdAt).toLocaleDateString()}
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <div className="relative" ref={openMenuId === t.id ? menuRef : undefined}>
                      <button
                        aria-label={`Actions for ${t.name}`}
                        aria-haspopup="menu"
                        aria-expanded={openMenuId === t.id}
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          setMenuPos({ top: rect.bottom + 4, right: window.innerWidth - rect.right });
                          setOpenMenuId((current) => (current === t.id ? null : t.id));
                        }}
                        className="p-1.5 rounded-lg hover:bg-white/5 text-white/20 hover:text-white transition-all"
                      >
                        <MoreHorizontal className="w-4 h-4" />
                      </button>
                      {openMenuId === t.id && menuPos && (
                        <div
                          role="menu"
                          style={{ top: menuPos.top, right: menuPos.right, background: "var(--bg-base)" }}
                          className="fixed z-40 w-44 rounded-xl border border-white/10 shadow-2xl py-1"
                        >
                          <button
                            role="menuitem"
                            onClick={() => { setOpenMenuId(null); openTenant(t.id); }}
                            className="w-full flex items-center gap-2 px-3 py-2 text-sm text-white/70 hover:text-white hover:bg-white/5"
                          >
                            <Eye className="w-4 h-4" /> View details
                          </button>
                          <button
                            role="menuitem"
                            onClick={() => { setOpenMenuId(null); setTenantToDelete(t); }}
                            className="w-full flex items-center gap-2 px-3 py-2 text-sm text-red-400 hover:bg-red-500/10"
                          >
                            <Trash2 className="w-4 h-4" /> Delete tenant
                          </button>
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {tenantToDelete && (
        <DeleteTenantModal
          tenant={{ id: tenantToDelete.id, name: tenantToDelete.name, users: tenantToDelete._count.users, clients: tenantToDelete._count.clients }}
          onClose={() => setTenantToDelete(null)}
          onDeleted={(id) => {
            setTenants((current) => current.filter((t) => t.id !== id));
            setTenantToDelete(null);
          }}
        />
      )}

      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setShowCreateModal(false)} />
          <form onSubmit={handleCreateTenant} className="relative w-full max-w-xl glass-card p-6 md:p-8 rounded-3xl border border-white/10 shadow-2xl space-y-5 animate-in zoom-in-95 duration-200">
            <button type="button" onClick={() => setShowCreateModal(false)} className="absolute top-5 right-5 p-2 text-white/40 hover:text-white rounded-full bg-white/5">✕</button>
            <div>
              <h2 className="text-2xl font-bold text-white mb-2" style={{ fontFamily: "'Outfit', sans-serif" }}>Create Tenant</h2>
              <p className="text-sm text-white/50">Provision a new organization space and register it in AuthHub.</p>
            </div>

            {createError && (
              <div className="rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
                {createError}
              </div>
            )}

            <div>
              <label className="block text-sm font-medium text-white/70 mb-2">Tenant Name</label>
              <input
                required
                autoFocus
                className="input-field"
                placeholder="VaultKit"
                value={createForm.name}
                onChange={(e) => setCreateForm((current) => ({ ...current, name: e.target.value }))}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-white/70 mb-2">Custom Domain</label>
                <input
                  className="input-field"
                  placeholder="auth.vaultkit.com"
                  value={createForm.customDomain}
                  onChange={(e) => setCreateForm((current) => ({ ...current, customDomain: e.target.value }))}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-white/70 mb-2">Primary Color</label>
                <input
                  className="input-field"
                  placeholder="#7c3aed"
                  value={createForm.primaryColor}
                  onChange={(e) => setCreateForm((current) => ({ ...current, primaryColor: e.target.value }))}
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-white/70 mb-2">Logo URL</label>
              <input
                className="input-field"
                placeholder="https://example.com/logo.png"
                value={createForm.logoUrl}
                onChange={(e) => setCreateForm((current) => ({ ...current, logoUrl: e.target.value }))}
              />
            </div>

            <div className="flex gap-3 pt-2">
              <button type="button" onClick={() => setShowCreateModal(false)} className="btn-secondary flex-1">
                Cancel
              </button>
              <button type="submit" disabled={isCreating} className="btn-primary flex-1 inline-flex items-center justify-center gap-2">
                {isCreating && <Loader2 className="w-4 h-4 animate-spin" />}
                {isCreating ? "Creating..." : "Create Tenant"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
