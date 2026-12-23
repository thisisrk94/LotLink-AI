import { useState } from 'react';
import { Building2, Plus, X } from 'lucide-react';
import type { WorkspaceState } from '../../server/types.ts';
import { api } from '../utils/api.ts';
import { formatDateTime } from '../utils/reconcileClient.ts';
import { BlueprintPanel } from '../components/BlueprintPanel.tsx';

interface Props {
  workspace: WorkspaceState;
  initialTab?: string;
  onWorkspaceChange: (ws: WorkspaceState) => void;
}

export function WorkspaceView({ workspace, initialTab, onWorkspaceChange }: Props) {
  const validTabs = ['profile', 'suppliers', 'buyers', 'audit', 'blueprint'] as const;
  const resolvedInitial = validTabs.includes(initialTab as (typeof validTabs)[number])
    ? (initialTab as (typeof validTabs)[number])
    : 'profile';
  const [tab, setTab] = useState<'profile' | 'suppliers' | 'buyers' | 'audit' | 'blueprint'>(resolvedInitial);
  const [bizForm, setBizForm] = useState({
    businessName: workspace.business.businessName,
    ownerName: workspace.business.ownerName,
    location: workspace.business.location,
    industry: workspace.business.industry,
    contactEmail: workspace.business.contactEmail,
    contactPhone: workspace.business.contactPhone,
  });
  const [savingBiz, setSavingBiz] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [showAddParty, setShowAddParty] = useState(false);
  const [partyForm, setPartyForm] = useState({
    type: 'supplier' as 'supplier' | 'subcontractor' | 'buyer',
    name: '',
    location: '',
    category: '',
    contactPerson: '',
    email: '',
  });

  const handleSaveBiz = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingBiz(true);
    setMsg(null);
    try {
      const res = await api.updateBusiness(bizForm);
      onWorkspaceChange(res.workspace);
      setMsg('Business profile updated.');
    } finally {
      setSavingBiz(false);
    }
  };

  const handleAddParty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!partyForm.name.trim()) return;
    const res = await api.addParty(partyForm);
    onWorkspaceChange(res.workspace);
    setPartyForm({ type: tab === 'buyers' ? 'buyer' : 'supplier', name: '', location: '', category: '', contactPerson: '', email: '' });
    setShowAddParty(false);
    setMsg(`Added ${partyForm.name} to directory.`);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-teal-700">{workspace.business.workspaceName} · {workspace.business.state}</p>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 mt-1">
            Business Workspace
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Manage company details, suppliers, subcontractors, buyers, and the complete verification audit trail.
          </p>
        </div>

        {(tab === 'suppliers' || tab === 'buyers') && (
          <button
            type="button"
            onClick={() => {
              setPartyForm((prev) => ({ ...prev, type: tab === 'buyers' ? 'buyer' : 'supplier' }));
              setShowAddParty(true);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            Add {tab === 'buyers' ? 'buyer' : 'supplier'}
          </button>
        )}
      </div>

      {msg && (
        <div className="px-4 py-2.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800 flex items-center justify-between">
          <span>{msg}</span>
          <button type="button" onClick={() => setMsg(null)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Segmented Tabs */}
      <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit overflow-x-auto max-w-full">
        {[
          { key: 'profile', label: 'Company profile' },
          { key: 'suppliers', label: `Suppliers (${workspace.suppliers.length})` },
          { key: 'buyers', label: `Buyers (${workspace.buyers.length})` },
          { key: 'audit', label: `Audit trail (${workspace.auditTrail.length})` },
          { key: 'blueprint', label: 'Pitch blueprint & team' },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key as typeof tab)}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              tab === t.key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'blueprint' && <BlueprintPanel />}

      {tab === 'profile' && (
        <form onSubmit={handleSaveBiz} className="bg-white border border-slate-200 rounded-lg p-6 max-w-2xl space-y-4 text-xs">
          <div className="flex items-center gap-3 pb-4 border-b border-slate-100">
            <img
              src="/src/assets/images/avatar_business_owner_1797932960413.jpg"
              alt={workspace.business.ownerName}
              referrerPolicy="no-referrer"
              className="w-12 h-12 rounded-full object-cover border border-slate-200"
            />
            <div>
              <h2 className="text-sm font-semibold text-slate-900">{workspace.business.businessName}</h2>
              <p className="text-slate-500">
                {workspace.business.gstinDemo} · {workspace.business.udyamDemo}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-slate-600 font-medium mb-1">Business name</label>
              <input
                type="text"
                value={bizForm.businessName}
                onChange={(e) => setBizForm({ ...bizForm, businessName: e.target.value })}
                className="w-full px-3 py-2 border border-slate-200 rounded-md bg-slate-50"
              />
            </div>
            <div>
              <label className="block text-slate-600 font-medium mb-1">Primary owner / operator</label>
              <input
                type="text"
                value={bizForm.ownerName}
                onChange={(e) => setBizForm({ ...bizForm, ownerName: e.target.value })}
                className="w-full px-3 py-2 border border-slate-200 rounded-md bg-slate-50"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-slate-600 font-medium mb-1">Facility location</label>
              <input
                type="text"
                value={bizForm.location}
                onChange={(e) => setBizForm({ ...bizForm, location: e.target.value })}
                className="w-full px-3 py-2 border border-slate-200 rounded-md bg-slate-50"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-slate-600 font-medium mb-1">Industry focus</label>
              <input
                type="text"
                value={bizForm.industry}
                onChange={(e) => setBizForm({ ...bizForm, industry: e.target.value })}
                className="w-full px-3 py-2 border border-slate-200 rounded-md bg-slate-50"
              />
            </div>
            <div>
              <label className="block text-slate-600 font-medium mb-1">Contact email</label>
              <input
                type="email"
                value={bizForm.contactEmail}
                onChange={(e) => setBizForm({ ...bizForm, contactEmail: e.target.value })}
                className="w-full px-3 py-2 border border-slate-200 rounded-md bg-slate-50"
              />
            </div>
            <div>
              <label className="block text-slate-600 font-medium mb-1">Contact phone</label>
              <input
                type="text"
                value={bizForm.contactPhone}
                onChange={(e) => setBizForm({ ...bizForm, contactPhone: e.target.value })}
                className="w-full px-3 py-2 border border-slate-200 rounded-md bg-slate-50 font-mono"
              />
            </div>
          </div>

          <div className="pt-2">
            <button
              type="submit"
              disabled={savingBiz}
              className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-60"
            >
              {savingBiz ? 'Saving...' : 'Save business profile'}
            </button>
          </div>
        </form>
      )}

      {(tab === 'suppliers' || tab === 'buyers') && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-5 font-medium">Organization</th>
                  <th className="py-2.5 px-4 font-medium">Category / Role</th>
                  <th className="py-2.5 px-4 font-medium">Location</th>
                  <th className="py-2.5 px-4 font-medium">Contact</th>
                  <th className="py-2.5 px-5 font-medium">GSTIN (Demo)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(tab === 'suppliers' ? workspace.suppliers : workspace.buyers).map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <td className="py-3.5 px-5 font-semibold text-slate-900">
                      <span className="inline-flex items-center gap-2">
                        <Building2 className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                        {p.name}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-slate-700">
                      {p.category}
                      <span className="block text-[11px] text-slate-400 capitalize">{p.type}</span>
                    </td>
                    <td className="py-3.5 px-4 text-slate-600">{p.location}</td>
                    <td className="py-3.5 px-4 text-slate-600">
                      {p.contactPerson}
                      <span className="block text-[11px] text-slate-400">{p.email}</span>
                    </td>
                    <td className="py-3.5 px-5 font-mono text-[11px] text-slate-500">{p.gstinDemo}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'audit' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">Verification & activity audit trail</h2>
          </div>
          <ul className="divide-y divide-slate-100">
            {workspace.auditTrail.map((evt) => (
              <li key={evt.id} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 text-xs">
                <div>
                  <span className="font-semibold text-slate-900">{evt.action}</span>
                  <span className="text-slate-400 mx-1.5">·</span>
                  <span className="text-slate-600">{evt.summary}</span>
                  <span className="block text-[11px] text-slate-400 mt-0.5">
                    {evt.actor} · Entity {evt.entityType} ({evt.entityId})
                  </span>
                </div>
                <span className="font-mono text-[11px] text-slate-400 tabular-nums whitespace-nowrap shrink-0">
                  {formatDateTime(evt.timestamp)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Add Party Modal */}
      {showAddParty && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          onClick={() => setShowAddParty(false)}
        >
          <form
            onSubmit={handleAddParty}
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl border border-slate-200 w-full max-w-md shadow-xl overflow-hidden text-xs"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Add {partyForm.type === 'buyer' ? 'buyer' : 'supplier / subcontractor'}
              </h3>
              <button type="button" onClick={() => setShowAddParty(false)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div>
                <label className="block text-slate-600 font-medium mb-1">Organization name *</label>
                <input
                  required
                  type="text"
                  value={partyForm.name}
                  onChange={(e) => setPartyForm({ ...partyForm, name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Location</label>
                <input
                  type="text"
                  value={partyForm.location}
                  onChange={(e) => setPartyForm({ ...partyForm, location: e.target.value })}
                  placeholder="Coimbatore, Tamil Nadu"
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Category</label>
                <input
                  type="text"
                  value={partyForm.category}
                  onChange={(e) => setPartyForm({ ...partyForm, category: e.target.value })}
                  placeholder="Raw material / CNC machining"
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 font-medium mb-1">Contact person</label>
                  <input
                    type="text"
                    value={partyForm.contactPerson}
                    onChange={(e) => setPartyForm({ ...partyForm, contactPerson: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 font-medium mb-1">Email</label>
                  <input
                    type="email"
                    value={partyForm.email}
                    onChange={(e) => setPartyForm({ ...partyForm, email: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
              </div>
            </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button type="button" onClick={() => setShowAddParty(false)} className="px-3 py-1.5 rounded-md text-slate-600 hover:bg-slate-200">
                Cancel
              </button>
              <button type="submit" className="px-4 py-1.5 rounded-md bg-teal-700 text-white font-medium hover:bg-teal-800">
                Save
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
