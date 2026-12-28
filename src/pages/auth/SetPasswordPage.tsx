import { useState } from 'react';
import { supabase } from '../../lib/supabase';
import { useToast } from '../../contexts/ToastContext';
import PawLogo from '../../components/ui/PawLogo';

export default function SetPasswordPage({ onDone }: { onDone: () => void }) {
  const { toast } = useToast();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    setSaving(true);
    setError('');
    const { error: updateError } = await supabase.auth.updateUser({ password });
    setSaving(false);
    if (updateError) return setError(updateError.message);
    window.history.replaceState({}, '', window.location.pathname + window.location.search);
    toast('Password saved.', 'success');
    onDone();
  }

  return (
    <div className="min-h-screen bg-[#FAF7F2] flex items-center justify-center px-4">
      <form onSubmit={handleSubmit} className="w-full max-w-sm bg-white rounded-2xl border border-gray-100 shadow-sm p-6 space-y-4">
        <div className="flex items-center gap-2 mb-1">
          <PawLogo size={22} color="#9C7A3C" />
          <span className="font-bold text-lg text-[#2B2620]">Pawsh</span>
        </div>
        <h1 className="font-serif text-2xl font-bold text-[#2B2620]">Set your password</h1>
        <p className="text-sm text-gray-500">Choose a password so you can sign in next time.</p>
        <input
          type="password" required minLength={8} autoComplete="new-password"
          value={password} onChange={e => setPassword(e.target.value)}
          placeholder="At least 8 characters"
          className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 bg-gray-50 text-sm"
        />
        <input
          type="password" required minLength={8} autoComplete="new-password"
          value={confirm} onChange={e => setConfirm(e.target.value)}
          placeholder="Confirm password"
          className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 bg-gray-50 text-sm"
        />
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button type="submit" disabled={saving} className="w-full py-2.5 rounded-xl text-sm font-semibold text-[#2B2620] disabled:opacity-60" style={{ backgroundColor: '#E8CB80' }}>
          {saving ? 'Saving…' : 'Save password'}
        </button>
      </form>
    </div>
  );
}
