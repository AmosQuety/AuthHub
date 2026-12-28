import React, { useState } from 'react';
import { AlertTriangle, Globe } from 'lucide-react';
import { api } from '../../../lib/api';
import type { OAuthClient } from '../types';

interface WebOriginsModalProps {
  client: OAuthClient;
  onClose: () => void;
  onSaved: (client: OAuthClient) => void;
}

/** Origins of the app's https (or localhost http) redirect URIs: the default list. */
function redirectUriOrigins(uris: string[]): string[] {
  const origins = new Set<string>();
  for (const uri of uris) {
    try {
      const url = new URL(uri);
      const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      if (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) origins.add(url.origin);
    } catch {
      // Not a URL (or a custom scheme): no web origin.
    }
  }
  return [...origins];
}

export function WebOriginsModal({ client, onClose, onSaved }: WebOriginsModalProps) {
  const [value, setValue] = useState((client.allowedOrigins ?? []).join('\n'));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const defaults = redirectUriOrigins(client.redirectUris);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      const allowedOrigins = value.split(/[,\n]/).map(o => o.trim()).filter(Boolean);
      const data = await api.patch(`/developer/clients/${client.clientId}`, { allowedOrigins });
      onSaved(data.client);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save web origins');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose}></div>
      <div className="relative glass-card w-full max-w-xl max-h-[90vh] overflow-y-auto p-6 md:p-8 rounded-3xl border border-white/10 shadow-2xl animate-in zoom-in-95 duration-200">
        <button onClick={onClose} className="absolute top-6 right-6 p-2 text-gray-500 hover:text-white rounded-full bg-white/5">✕</button>
        <div className="flex items-center gap-3 mb-2">
          <Globe className="w-5 h-5 text-cyan-400" />
          <h2 className="text-2xl font-bold text-white">Allowed Web Origins</h2>
        </div>
        <p className="text-sm text-gray-400 mb-6">
          Browser apps on these origins can call AuthHub directly for <span className="text-white font-bold">{client.name}</span>, for example to exchange the login code for tokens. Apps that call AuthHub only from their own server don't need any.
        </p>

        <form onSubmit={handleSave} className="space-y-6">
          {error && (
            <div className="flex items-start gap-3 rounded-2xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
              <AlertTriangle className="mt-0.5 w-4 h-4 shrink-0 text-red-300" />
              <div>{error}</div>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-300 mb-2">Origins (one per line)</label>
            <textarea
              autoFocus
              className="input-field min-h-[110px] py-3 text-sm font-mono"
              placeholder={defaults.join('\n') || 'https://myapp.com'}
              value={value}
              onChange={e => setValue(e.target.value)}
            />
            <p className="text-[10px] text-gray-500 mt-2">
              Use https, or http only for localhost, with no path or wildcard. Leave empty to use the origins of your redirect URIs
              {defaults.length > 0 ? `: ${defaults.join(', ')}.` : ' (none of yours has a web origin yet).'}
            </p>
          </div>

          <div className="rounded-xl border border-white/5 bg-white/5 p-4 text-xs text-gray-400">
            <div className="font-bold text-white mb-1">Allowed now</div>
            {(client.effectiveOrigins ?? []).length > 0
              ? (client.effectiveOrigins ?? []).map(o => <div key={o} className="font-mono">{o}</div>)
              : <div>No browser origins.</div>}
          </div>

          <button type="submit" disabled={saving} className="w-full btn-primary py-3 text-base">
            {saving ? 'Saving…' : 'Save Web Origins'}
          </button>
        </form>
      </div>
    </div>
  );
}
