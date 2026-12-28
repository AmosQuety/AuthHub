import { useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { api } from "../../lib/api";

export interface DeletableTenant {
  id: string;
  name: string;
  users: number;
  clients: number;
}

interface Props {
  tenant: DeletableTenant;
  onClose: () => void;
  onDeleted: (id: string) => void;
}

/**
 * Asks the admin to type the tenant's name before deleting it. Tenants that
 * still have users or applications can't be deleted (the API refuses them
 * too), so for those the dialog only explains what has to go first.
 */
export default function DeleteTenantModal({ tenant, onClose, onDeleted }: Props) {
  const [typedName, setTypedName] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState("");

  const blocked = tenant.users > 0 || tenant.clients > 0;
  const nameMatches = typedName.trim() === tenant.name;

  const handleDelete = async () => {
    if (blocked || !nameMatches) return;
    setIsDeleting(true);
    setError("");
    try {
      await api.delete(`/auth/admin/tenants/${tenant.id}`);
      onDeleted(tenant.id);
    } catch (err: any) {
      setError(err?.message || "Failed to delete tenant");
      setIsDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="delete-tenant-title">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={isDeleting ? undefined : onClose} />
      <div className="relative w-full max-w-md glass-card p-6 md:p-8 rounded-3xl border border-white/10 shadow-2xl space-y-5 animate-in zoom-in-95 duration-200">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 flex items-center justify-center flex-shrink-0">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div>
            <h2 id="delete-tenant-title" className="text-xl font-bold text-white" style={{ fontFamily: "'Outfit', sans-serif" }}>
              Delete {tenant.name}?
            </h2>
            <p className="text-sm text-white/50 mt-1">
              {blocked
                ? "This tenant can't be deleted yet."
                : "This permanently removes the tenant and its webhook endpoints. It can't be undone."}
            </p>
          </div>
        </div>

        {blocked ? (
          <div className="rounded-xl border border-amber-500/20 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
            It still has {tenant.users} user{tenant.users === 1 ? "" : "s"} and {tenant.clients} application
            {tenant.clients === 1 ? "" : "s"}. Move or remove them first, then delete the tenant.
          </div>
        ) : (
          <div>
            <label htmlFor="confirm-tenant-name" className="block text-sm font-medium text-white/70 mb-2">
              Type <span className="font-mono text-white">{tenant.name}</span> to confirm
            </label>
            <input
              id="confirm-tenant-name"
              autoFocus
              autoComplete="off"
              className="input-field"
              value={typedName}
              onChange={(e) => setTypedName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") handleDelete(); }}
            />
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">{error}</div>
        )}

        <div className="flex gap-3 pt-1">
          <button type="button" onClick={onClose} disabled={isDeleting} className="btn-secondary flex-1">
            {blocked ? "Close" : "Cancel"}
          </button>
          {!blocked && (
            <button
              type="button"
              onClick={handleDelete}
              disabled={!nameMatches || isDeleting}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-red-500/15 hover:bg-red-500/25 text-red-300 text-sm font-semibold border border-red-500/30 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {isDeleting && <Loader2 className="w-4 h-4 animate-spin" />}
              {isDeleting ? "Deleting..." : "Delete tenant"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
