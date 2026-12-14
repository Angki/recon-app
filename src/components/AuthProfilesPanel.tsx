import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, KeyRound, Loader2, ShieldCheck, Trash2, X } from 'lucide-react';
import type { AuthProfileInput, AuthProfilePublic, AuthProfileType } from '../types/global';

const AUTH_TYPES: Array<{ value: AuthProfileType; label: string }> = [
  { value: 'bearer', label: 'Bearer token' },
  { value: 'basic', label: 'Basic (user:password)' },
  { value: 'apiKey', label: 'API key header' },
  { value: 'cookie', label: 'Cookie header' },
  { value: 'custom', label: 'Custom header value' }
];

const inputClass = 'w-full bg-[var(--bg-app)] border border-[var(--border-card)] rounded-lg px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)] font-mono';

export function AuthProfilesPanel() {
  const [profiles, setProfiles] = useState<AuthProfilePublic[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [name, setName] = useState('');
  const [type, setType] = useState<AuthProfileType>('bearer');
  const [secret, setSecret] = useState('');
  const [headerName, setHeaderName] = useState('X-API-Key');
  const [expiresAt, setExpiresAt] = useState('');
  const [healthUrl, setHealthUrl] = useState('');

  const loadProfiles = async () => {
    setLoading(true);
    setError('');
    try {
      setProfiles(await window.api.getAuthProfiles());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load auth profiles.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadProfiles();
  }, []);

  const resetForm = () => {
    setName('');
    setType('bearer');
    setSecret('');
    setHeaderName('X-API-Key');
    setExpiresAt('');
    setHealthUrl('');
  };

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setNotice('');
    if (!name.trim() || !secret) {
      setError('Profile name and secret are required.');
      return;
    }
    setSaving(true);
    try {
      const payload: AuthProfileInput = { name: name.trim(), type, rawSecret: secret };
      if (type === 'apiKey' || type === 'custom') payload.headerName = headerName.trim() || undefined;
      if (expiresAt) payload.expiresAt = new Date(expiresAt).toISOString();
      if (healthUrl.trim()) {
        payload.sessionHealthCheck = { endpointUrl: healthUrl.trim(), expectedStatus: 200, timeoutMs: 5000 };
      }
      const profile = await window.api.createAuthProfile(payload);
      setProfiles(previous => [...previous, profile]);
      setNotice(`Profile '${profile.name}' encrypted and saved.`);
      resetForm();
      setShowForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the auth profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleValidate = async (profile: AuthProfilePublic) => {
    setBusyId(profile.id);
    setError('');
    setNotice('');
    try {
      const result = await window.api.validateAuthSession(profile.id);
      setNotice(result.valid ? `Session for '${result.profileName}' is valid and ready for launch.` : 'Session validation failed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Session validation failed.');
    } finally {
      setBusyId('');
    }
  };

  const handleDelete = async (profileId: string) => {
    setBusyId(profileId);
    setError('');
    setNotice('');
    try {
      const removed = await window.api.deleteAuthProfile(profileId);
      if (removed) {
        setProfiles(previous => previous.filter(profile => profile.id !== profileId));
        setNotice('Auth profile removed from the encrypted vault.');
      } else {
        setError('Auth profile was not found.');
      }
      setDeleteTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete the auth profile.');
    } finally {
      setBusyId('');
    }
  };

  return (
    <section className="theme-card rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold text-sm flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[var(--accent-primary)]" />
            Authentication Profiles
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Secrets are encrypted with AES-256-GCM under an OS-protected key. Raw tokens are kept in memory only and are
            never returned to the renderer after saving.
          </p>
        </div>
        <button
          type="button"
          onClick={() => { setShowForm(value => !value); setError(''); setNotice(''); }}
          className="rounded-lg border border-[var(--border-card)] px-3 py-1.5 text-xs font-mono hover:bg-white/5 flex items-center gap-1.5"
        >
          {showForm ? <X className="w-3.5 h-3.5" /> : <KeyRound className="w-3.5 h-3.5" />}
          {showForm ? 'Close form' : 'New profile'}
        </button>
      </div>

      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
      {notice && <p role="status" className="text-xs text-emerald-400 flex items-center gap-1.5"><CheckCircle2 className="w-3.5 h-3.5" />{notice}</p>}

      {showForm && (
        <form onSubmit={handleCreate} className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-xl bg-[var(--bg-app)] border border-[var(--border-card)]">
          <label className="text-[11px] text-[var(--text-secondary)]">
            Profile name
            <input className={inputClass} value={name} onChange={event => setName(event.target.value)} maxLength={120} required />
          </label>
          <label className="text-[11px] text-[var(--text-secondary)]">
            Auth type
            <select className={inputClass} value={type} onChange={event => setType(event.target.value as AuthProfileType)}>
              {AUTH_TYPES.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="text-[11px] text-[var(--text-secondary)] sm:col-span-2">
            Secret {type === 'basic' ? '(user:password)' : ''}
            <input type="password" className={inputClass} value={secret} onChange={event => setSecret(event.target.value)} autoComplete="off" required />
          </label>
          {(type === 'apiKey' || type === 'custom') && (
            <label className="text-[11px] text-[var(--text-secondary)]">
              Header name
              <input className={inputClass} value={headerName} onChange={event => setHeaderName(event.target.value)} />
            </label>
          )}
          <label className="text-[11px] text-[var(--text-secondary)]">
            Expiry (optional)
            <input type="datetime-local" className={inputClass} value={expiresAt} onChange={event => setExpiresAt(event.target.value)} />
          </label>
          <label className="text-[11px] text-[var(--text-secondary)] sm:col-span-2">
            Session health check URL (optional)
            <input type="url" className={inputClass} value={healthUrl} onChange={event => setHealthUrl(event.target.value)} placeholder="https://target.example.com/api/me" />
          </label>
          <div className="sm:col-span-2 flex items-center justify-between">
            <span className="text-[10px] text-[var(--text-muted)] flex items-center gap-1.5">
              <ShieldCheck className="w-3 h-3" /> Fails closed when expired or unreachable.
            </span>
            <button type="submit" disabled={saving} className="rounded-lg bg-[var(--accent-primary)]/15 text-[var(--accent-primary)] border border-[var(--border-glow)] px-3 py-1.5 text-xs font-mono flex items-center gap-1.5 disabled:opacity-50">
              {saving && <Loader2 className="w-3 h-3 animate-spin" />}
              {saving ? 'Encrypting...' : 'Save profile'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p role="status" className="text-xs text-[var(--text-secondary)]">Unlocking encrypted vault...</p>
      ) : profiles.length === 0 ? (
        <p className="text-xs text-[var(--text-secondary)]">No persisted auth profiles. Create one to reuse an authenticated session across scans.</p>
      ) : (
        <div className="space-y-2">
          {profiles.map(profile => (
            <div key={profile.id} className="p-2.5 rounded-lg border border-[var(--border-card)] bg-[var(--bg-app)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-2">
                    {profile.name}
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-card)] text-[var(--text-secondary)]">{profile.type}</span>
                    {profile.hasSecret ? (
                      <span className="text-[10px] font-mono text-emerald-400">{profile.maskedToken}</span>
                    ) : (
                      <span className="text-[10px] font-mono text-red-400">secret missing</span>
                    )}
                  </div>
                  <div className="text-[10px] text-[var(--text-muted)] font-mono mt-0.5">
                    {profile.headerName ? `${profile.headerName} · ` : ''}
                    {profile.expiresAt ? `expires ${new Date(profile.expiresAt).toLocaleString()}` : 'no expiry'}
                    {profile.sessionHealthCheck ? ` · health ${profile.sessionHealthCheck.endpointUrl}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleValidate(profile)}
                    disabled={busyId === profile.id}
                    className="rounded-lg border border-[var(--border-card)] px-2.5 py-1 text-[11px] font-mono hover:bg-white/5 disabled:opacity-50 flex items-center gap-1"
                  >
                    {busyId === profile.id && <Loader2 className="w-3 h-3 animate-spin" />}
                    Validate
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(deleteTarget === profile.id ? null : profile.id)}
                    disabled={busyId === profile.id}
                    className="rounded-lg border border-red-500/30 text-red-400 px-2.5 py-1 text-[11px] font-mono hover:bg-red-500/10 disabled:opacity-50 flex items-center gap-1"
                  >
                    <Trash2 className="w-3 h-3" />
                    Delete
                  </button>
                </div>
              </div>
              {deleteTarget === profile.id && (
                <div className="mt-2 flex flex-wrap items-center justify-end gap-2 text-[11px] text-amber-400">
                  <span>Remove this profile and its encrypted secret?</span>
                  <button type="button" onClick={() => setDeleteTarget(null)} className="rounded border border-[var(--border-card)] px-2 py-1 text-[var(--text-secondary)]">Cancel</button>
                  <button type="button" onClick={() => void handleDelete(profile.id)} disabled={busyId === profile.id} className="rounded border border-red-500/40 bg-red-500/10 px-2 py-1 font-semibold disabled:opacity-50">Confirm delete</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
