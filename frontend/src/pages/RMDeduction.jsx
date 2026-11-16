import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/axios';
import { useAuth } from '../context/AuthContext';
import TablePagination, { getDensityClass } from '../components/common/TablePagination';

const RMDeduction = () => {
  const navigate = useNavigate();
  const { user, isSuperAdmin, canCreate, canDelete } = useAuth();

  // Helper for today's date in IST (YYYY-MM-DD)
  const getTodayISTStr = () => {
    const now = new Date();
    const offset = now.getTimezoneOffset();
    const istDate = new Date(now.getTime() + (330 + offset) * 60000);
    const yyyy = istDate.getFullYear();
    const mm = String(istDate.getMonth() + 1).padStart(2, '0');
    const dd = String(istDate.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  };

  // Form State
  const [deductionDate, setDeductionDate] = useState(getTodayISTStr());
  const [categories, setCategories] = useState([]);
  const [materials, setAllMaterials] = useState([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState('');
  const [selectedRmId, setSelectedRmId] = useState('');
  const [selectedUnit, setSelectedUnit] = useState('');
  const [availableUnits, setAvailableUnits] = useState([]);
  const [currentStock, setCurrentStock] = useState(null);
  const [loadingStock, setLoadingStock] = useState(false);
  const [quantity, setQuantity] = useState('');
  const [remarks, setRemarks] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [formSuccess, setFormSuccess] = useState('');

  // Deductions History List State
  const [deductions, setDeductions] = useState([]);
  const [loadingList, setLoadingList] = useState(true);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [density, setDensity] = useState('medium');
  const [filterCategory, setFilterCategory] = useState('ALL');
  const [filterSearch, setFilterSearch] = useState('');

  // Cancel Modal State
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [deductionToCancel, setDeductionToCancel] = useState(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');

  // Check permissions: super admin or module permission
  const userCanCreate = isSuperAdmin || canCreate('rm-deductions') || canCreate('raw-material-ledger');
  const userCanCancel = isSuperAdmin || canDelete('rm-deductions') || canDelete('raw-material-ledger');

  // Load Categories & Materials on mount
  useEffect(() => {
    fetchCategoriesAndMaterials();
    fetchDeductions();
  }, []);

  const fetchCategoriesAndMaterials = async () => {
    try {
      const [catRes, matRes] = await Promise.all([
        api.get('/raw-materials/categories'),
        api.get('/raw-materials', { params: { limit: 500, activeOnly: true } })
      ]);
      if (catRes.data.ok) setCategories(catRes.data.categories || []);
      if (matRes.data.ok) setAllMaterials(matRes.data.materials || []);
    } catch (err) {
      console.error('Failed to fetch categories/materials:', err);
    }
  };

  const fetchDeductions = async () => {
    try {
      setLoadingList(true);
      const res = await api.get('/rm-deductions');
      if (res.data.ok) {
        setDeductions(res.data.deductions || []);
      }
    } catch (err) {
      console.error('Failed to fetch deductions:', err);
    } finally {
      setLoadingList(false);
    }
  };

  // Unit helper for packaging units
  const getSecondUnitName = (catName) => {
    const name = String(catName || '').toLowerCase().trim();
    if (name === 'preforms') return 'BAGS';
    if (name === 'labels') return 'ROLLS';
    if (name === 'caps') return 'BOXES';
    if (name === 'shrink rolls') return 'ROLLS';
    if (name === 'handles') return 'BAGS';
    if (name === 'box') return 'CUTS';
    if (name === 'bottles') return 'BAGS';
    return null;
  };

  // Update available materials when category changes
  const filteredMaterials = selectedCategoryId
    ? materials.filter(m => String(m.category_id) === String(selectedCategoryId))
    : materials;

  const handleCategoryChange = (catId) => {
    setSelectedCategoryId(catId);
    setSelectedRmId('');
    setSelectedUnit('');
    setAvailableUnits([]);
    setCurrentStock(null);
    setFormError('');
  };

  const handleMaterialChange = (rmId) => {
    setSelectedRmId(rmId);
    setFormError('');
    if (!rmId) {
      setSelectedUnit('');
      setAvailableUnits([]);
      setCurrentStock(null);
      return;
    }

    const mat = materials.find(m => String(m.id) === String(rmId));
    const cat = categories.find(c => String(c.id) === String(mat?.category_id || selectedCategoryId));
    const catName = cat?.name || '';
    const secondUnit = getSecondUnitName(catName);

    const units = new Set();
    if (secondUnit) units.add(secondUnit);
    if (mat?.unit && mat.unit.toUpperCase() !== 'PCS') {
      units.add(mat.unit.toUpperCase());
    }
    // Default packaging units if none explicitly found
    if (units.size === 0) {
      units.add('BAGS');
      units.add('BOX');
      units.add('ROLLS');
    }

    const unitList = Array.from(units);
    setAvailableUnits(unitList);
    const chosenUnit = unitList[0] || 'BAGS';
    setSelectedUnit(chosenUnit);
  };

  // Fetch real-time stock when rmId or unit changes
  useEffect(() => {
    if (selectedRmId && selectedUnit) {
      fetchStock(selectedRmId, selectedUnit);
    } else {
      setCurrentStock(null);
    }
  }, [selectedRmId, selectedUnit]);

  const fetchStock = async (rmId, unit) => {
    try {
      setLoadingStock(true);
      setCurrentStock(null);
      const res = await api.get('/rm-deductions/stock', {
        params: { sub_product_id: rmId, unit }
      });
      if (res.data.ok) {
        setCurrentStock(res.data.stock ?? 0);
      }
    } catch (err) {
      console.error('Failed to fetch stock:', err);
      setCurrentStock(0);
    } finally {
      setLoadingStock(false);
    }
  };

  // Form Submit Handler
  const handleSubmit = async (e) => {
    e.preventDefault();
    setFormError('');
    setFormSuccess('');

    if (!deductionDate) {
      setFormError('Please select a deduction date.');
      return;
    }
    if (!selectedRmId) {
      setFormError('Please select a raw material sub-product.');
      return;
    }
    if (!selectedUnit) {
      setFormError('Please select a packaging unit (BAGS/BOX/ROLLS).');
      return;
    }

    const qty = parseFloat(quantity);
    if (isNaN(qty) || qty <= 0) {
      setFormError('Deduction quantity must be greater than 0.');
      return;
    }

    if (currentStock !== null && qty > currentStock) {
      setFormError(`Cannot deduct ${qty} ${selectedUnit}. Current available stock is only ${currentStock} ${selectedUnit}.`);
      return;
    }

    try {
      setSubmitting(true);
      const res = await api.post('/rm-deductions', {
        deduction_date: deductionDate,
        sub_product_id: selectedRmId,
        unit: selectedUnit,
        quantity: qty,
        remarks: remarks.trim()
      });

      if (res.data.ok) {
        setFormSuccess(`Successfully deducted ${qty} ${selectedUnit}! New closing stock: ${res.data.stock_after} ${selectedUnit}.`);
        setQuantity('');
        setRemarks('');
        // Refresh current stock snapshot & deductions list
        fetchStock(selectedRmId, selectedUnit);
        fetchDeductions();
      }
    } catch (err) {
      console.error('Deduction failed:', err);
      setFormError(err.response?.data?.error || 'Failed to submit deduction.');
    } finally {
      setSubmitting(false);
    }
  };

  // Cancellation Modal & Handler
  const handleOpenCancelModal = (deduction) => {
    setDeductionToCancel(deduction);
    setCancelReason('');
    setCancelError('');
    setCancelModalOpen(true);
  };

  const handleConfirmCancel = async (e) => {
    e.preventDefault();
    if (!cancelReason.trim()) {
      setCancelError('Please enter a cancellation reason.');
      return;
    }

    try {
      setCancelling(true);
      setCancelError('');
      const res = await api.post(`/rm-deductions/${deductionToCancel.id}/cancel`, {
        cancel_reason: cancelReason.trim()
      });

      if (res.data.ok) {
        setCancelModalOpen(false);
        setDeductionToCancel(null);
        fetchDeductions();
        if (selectedRmId && selectedUnit) {
          fetchStock(selectedRmId, selectedUnit);
        }
      }
    } catch (err) {
      console.error('Cancellation failed:', err);
      setCancelError(err.response?.data?.error || 'Failed to cancel deduction.');
    } finally {
      setCancelling(false);
    }
  };

  const formatDateDDMMYYYY = (dateStr) => {
    if (!dateStr) return '—';
    const parts = String(dateStr).split('T')[0].split('-');
    if (parts.length === 3) {
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
    return dateStr;
  };

  // Filtered Deductions for Table
  const filteredDeductions = deductions.filter(d => {
    const matchCat = filterCategory === 'ALL' || String(d.category_name || '').toUpperCase() === filterCategory.toUpperCase();
    const query = filterSearch.trim().toLowerCase();
    const matchSearch = !query ||
      String(d.sub_product_name || '').toLowerCase().includes(query) ||
      String(d.unit || '').toLowerCase().includes(query) ||
      String(d.remarks || '').toLowerCase().includes(query) ||
      String(d.created_by_name || '').toLowerCase().includes(query);
    return matchCat && matchSearch;
  });

  const totalPages = Math.ceil(filteredDeductions.length / limit) || 1;
  const activePage = Math.min(page, totalPages);
  const pagedDeductions = filteredDeductions.slice((activePage - 1) * limit, activePage * limit);

  return (
    <div className="space-y-6 animate-fade-in w-full pb-12">
      {/* HEADER */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate('/raw-material-ledger-bags')}
            className="px-4 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-all shadow-sm"
          >
            ← Back to Bag Ledger
          </button>
          <div>
            <h1 className="text-2xl font-black text-slate-800 tracking-tight uppercase">
              RM DEDUCTION (BAG/BOX/ROLLS)
            </h1>
            <p className="text-slate-500 text-xs font-semibold mt-0.5">
              Record packaging stock deductions &bull; Decoupled from PCS production stock
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              fetchDeductions();
              if (selectedRmId && selectedUnit) fetchStock(selectedRmId, selectedUnit);
            }}
            className="px-4 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-all shadow-sm flex items-center gap-1.5"
          >
            🔄 Refresh
          </button>
        </div>
      </div>

      {/* FORM CARD */}
      <div className="card-premium p-6 shadow-md border border-slate-200/80 rounded-3xl bg-white space-y-6">
        <div className="border-b border-slate-100 pb-4 flex flex-col md:flex-row md:items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-black text-slate-800 tracking-tight flex items-center gap-2 uppercase">
              <span>➖</span> NEW RAW MATERIAL DEDUCTION
            </h2>
            <p className="text-slate-500 text-xs font-medium mt-0.5">
              Deductions are instantly reflected in the <strong className="text-slate-700">BAG/BOX/ROLLS Ledger</strong> as Stock OUT.
            </p>
          </div>
          {currentStock !== null && (
            <div className="flex items-center gap-2 bg-blue-50 border border-blue-200 text-blue-800 px-4 py-2 rounded-2xl text-xs font-bold">
              <span>📦</span>
              <span>Available Stock:</span>
              <span className="text-base font-black text-[#0066cc]">
                {loadingStock ? '...' : currentStock.toLocaleString('en-IN')} {selectedUnit}
              </span>
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            {/* Deduction Date */}
            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-600 uppercase tracking-wider block">
                Deduction Date *
              </label>
              <input
                type="date"
                value={deductionDate}
                onChange={(e) => setDeductionDate(e.target.value)}
                className="w-full h-11 px-3 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm font-semibold focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all outline-none"
                required
              />
            </div>

            {/* Category */}
            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-600 uppercase tracking-wider block">
                Category *
              </label>
              <select
                value={selectedCategoryId}
                onChange={(e) => handleCategoryChange(e.target.value)}
                className="w-full h-11 px-3 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm font-semibold focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all outline-none cursor-pointer"
                required
              >
                <option value="">-- Select Category --</option>
                {categories.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>

            {/* Sub Product */}
            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-600 uppercase tracking-wider block">
                Sub Product *
              </label>
              <select
                value={selectedRmId}
                onChange={(e) => handleMaterialChange(e.target.value)}
                disabled={!selectedCategoryId && filteredMaterials.length === 0}
                className="w-full h-11 px-3 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm font-semibold focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all outline-none cursor-pointer disabled:bg-slate-50 disabled:text-slate-400"
                required
              >
                <option value="">-- Select Sub Product --</option>
                {filteredMaterials.map(m => (
                  <option key={m.id} value={m.id}>{m.sub_product_name}</option>
                ))}
              </select>
            </div>

            {/* Packaging Unit */}
            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-600 uppercase tracking-wider block">
                Unit (BAG/BOX/ROLL) *
              </label>
              <select
                value={selectedUnit}
                onChange={(e) => setSelectedUnit(e.target.value)}
                disabled={availableUnits.length === 0}
                className="w-full h-11 px-3 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm font-semibold focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all outline-none cursor-pointer disabled:bg-slate-50 disabled:text-slate-400"
                required
              >
                {availableUnits.map(u => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Quantity to Deduct */}
            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-600 uppercase tracking-wider block">
                Quantity to Deduct *
              </label>
              <div className="relative">
                <input
                  type="number"
                  step="any"
                  min="0.01"
                  placeholder="e.g. 5"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm font-bold focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all outline-none"
                  required
                />
                {selectedUnit && (
                  <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-black text-slate-400">
                    {selectedUnit}
                  </span>
                )}
              </div>
            </div>

            {/* Remarks / Reason */}
            <div className="md:col-span-2 space-y-1">
              <label className="text-[11px] font-bold text-slate-600 uppercase tracking-wider block">
                Remarks / Deduction Reason (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. Physical sample testing, damaged packaging, or manual dispatch..."
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                className="w-full h-11 px-3 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm font-medium focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all outline-none"
              />
            </div>
          </div>

          {/* Error & Success Messages */}
          {formError && (
            <div className="bg-rose-50 border border-rose-200 text-rose-700 p-3.5 rounded-xl text-xs font-bold animate-fade-in flex items-center gap-2">
              <span>⚠️</span>
              <span>{formError}</span>
            </div>
          )}

          {formSuccess && (
            <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 p-3.5 rounded-xl text-xs font-bold animate-fade-in flex items-center gap-2">
              <span>✅</span>
              <span>{formSuccess}</span>
            </div>
          )}

          {/* Action Button */}
          <div className="flex justify-end pt-2">
            <button
              type="submit"
              disabled={submitting || !userCanCreate}
              className="px-8 h-12 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-sm shadow-md shadow-rose-200 transition-all flex items-center justify-center gap-2 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <span>➖</span>
              {submitting ? 'Deducting Stock...' : 'Submit Deduction'}
            </button>
          </div>
        </form>
      </div>

      {/* RECENT DEDUCTIONS TABLE */}
      <div className="card-premium p-6 shadow-md border border-slate-200/80 rounded-3xl bg-white space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-lg font-black text-slate-800 tracking-tight flex items-center gap-2 uppercase">
              <span>📜</span> RECENT DEDUCTIONS AUDIT LOG
            </h2>
            <p className="text-slate-500 text-xs font-medium mt-0.5">
              Historical record of all packaging deductions and reverse cancellations
            </p>
          </div>

          {/* Filters */}
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={filterCategory}
              onChange={(e) => {
                setFilterCategory(e.target.value);
                setPage(1);
              }}
              className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-bold outline-none cursor-pointer"
            >
              <option value="ALL">All Categories</option>
              {categories.map(c => (
                <option key={c.id} value={c.name}>{c.name}</option>
              ))}
            </select>

            <input
              type="text"
              placeholder="Search deductions..."
              value={filterSearch}
              onChange={(e) => {
                setFilterSearch(e.target.value);
                setPage(1);
              }}
              className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-slate-800 text-xs font-medium outline-none"
            />
          </div>
        </div>

        {loadingList ? (
          <div className="py-16 text-center text-slate-400">
            <span className="loading loading-spinner text-primary block mx-auto mb-2"></span>
            Loading recent deductions...
          </div>
        ) : filteredDeductions.length === 0 ? (
          <div className="py-16 text-center text-slate-400 font-semibold italic text-sm">
            No deductions found.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-slate-100">
            <table className="table w-full">
              <thead>
                <tr className="bg-slate-50 text-slate-500 font-black uppercase text-[11px] border-b border-slate-100">
                  <th className={`${getDensityClass(density, true)} text-left`}>Date</th>
                  <th className={`${getDensityClass(density, true)} text-left`}>Sub Product</th>
                  <th className={`${getDensityClass(density, true)} text-center`}>Category</th>
                  <th className={`${getDensityClass(density, true)} text-center`}>Unit</th>
                  <th className={`${getDensityClass(density, true)} text-right text-rose-600`}>Qty Deducted</th>
                  <th className={`${getDensityClass(density, true)} text-right`}>Stock Before</th>
                  <th className={`${getDensityClass(density, true)} text-right`}>Stock After</th>
                  <th className={`${getDensityClass(density, true)} text-left`}>Logged By</th>
                  <th className={`${getDensityClass(density, true)} text-left`}>Remarks</th>
                  <th className={`${getDensityClass(density, true)} text-center`}>Status</th>
                  <th className={`${getDensityClass(density, true)} text-center`}>Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50 text-xs font-medium">
                {pagedDeductions.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/50 transition-colors">
                    <td className={`${getDensityClass(density)} text-slate-700 font-bold whitespace-nowrap`}>
                      {formatDateDDMMYYYY(row.deduction_date)}
                    </td>
                    <td className={`${getDensityClass(density)} text-slate-800 font-black`}>
                      {row.sub_product_name}
                    </td>
                    <td className={`${getDensityClass(density)} text-center`}>
                      <span className="bg-slate-100 text-slate-600 px-2 py-0.5 rounded-md text-[10px] font-bold">
                        {row.category_name}
                      </span>
                    </td>
                    <td className={`${getDensityClass(density)} text-center font-black text-slate-500`}>
                      {row.unit}
                    </td>
                    <td className={`${getDensityClass(density)} text-right font-black text-rose-600`}>
                      -{parseFloat(row.quantity).toLocaleString('en-IN')}
                    </td>
                    <td className={`${getDensityClass(density)} text-right text-slate-500`}>
                      {row.stock_before !== null ? parseFloat(row.stock_before).toLocaleString('en-IN') : '—'}
                    </td>
                    <td className={`${getDensityClass(density)} text-right font-bold text-slate-700`}>
                      {row.stock_after !== null ? parseFloat(row.stock_after).toLocaleString('en-IN') : '—'}
                    </td>
                    <td className={`${getDensityClass(density)} text-slate-600 whitespace-nowrap`}>
                      {row.created_by_name || 'System'}
                    </td>
                    <td className={`${getDensityClass(density)} text-slate-500 max-w-[200px] truncate`} title={row.remarks || ''}>
                      {row.remarks || '—'}
                    </td>
                    <td className={`${getDensityClass(density)} text-center`}>
                      {row.is_cancelled ? (
                        <span className="bg-rose-50 text-rose-700 border border-rose-200 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase">
                          Cancelled
                        </span>
                      ) : (
                        <span className="bg-emerald-50 text-emerald-700 border border-emerald-200 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase">
                          Active
                        </span>
                      )}
                    </td>
                    <td className={`${getDensityClass(density)} text-center`}>
                      {!row.is_cancelled && userCanCancel ? (
                        <button
                          onClick={() => handleOpenCancelModal(row)}
                          className="px-2.5 py-1 bg-white hover:bg-rose-50 text-rose-600 hover:text-rose-700 border border-rose-200 rounded-lg text-[11px] font-bold transition-all shadow-xs"
                          title="Reverse this deduction"
                        >
                          Reverse
                        </button>
                      ) : row.is_cancelled ? (
                        <span className="text-[10px] text-slate-400 italic" title={row.cancel_reason || ''}>
                          {row.cancel_reason ? `(${row.cancel_reason})` : 'Reversed'}
                        </span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {filteredDeductions.length > 0 && (
          <TablePagination
            page={activePage}
            limit={limit}
            total={filteredDeductions.length}
            onPageChange={setPage}
            onLimitChange={setLimit}
            density={density}
            onDensityChange={setDensity}
          />
        )}
      </div>

      {/* CANCELLATION MODAL */}
      {cancelModalOpen && deductionToCancel && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/40 backdrop-blur-xs pointer-events-auto p-4"
          onClick={() => setCancelModalOpen(false)}
        >
          <div
            className="bg-white rounded-3xl shadow-2xl border border-slate-200 w-full max-w-md p-6 flex flex-col pointer-events-auto relative animate-fade-in space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setCancelModalOpen(false)}
              className="absolute right-5 top-5 w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center font-bold text-sm text-slate-500 transition-colors"
            >
              ✕
            </button>

            <div>
              <h3 className="text-lg font-black text-slate-800 uppercase tracking-tight flex items-center gap-2">
                <span>🔄</span> REVERSE RM DEDUCTION
              </h3>
              <p className="text-xs text-slate-500 font-medium mt-1">
                This will reverse the deduction of <strong className="text-slate-800">{deductionToCancel.quantity} {deductionToCancel.unit}</strong> for <strong className="text-slate-800">{deductionToCancel.sub_product_name}</strong>.
              </p>
            </div>

            <form onSubmit={handleConfirmCancel} className="space-y-4">
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-600 uppercase tracking-wider block">
                  Cancellation Reason *
                </label>
                <textarea
                  rows={3}
                  placeholder="e.g. Entry made by mistake, returned back to stock, etc."
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  className="w-full p-3 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm font-medium focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all outline-none"
                  required
                />
              </div>

              {cancelError && (
                <div className="bg-rose-50 border border-rose-200 text-rose-700 p-3 rounded-xl text-xs font-bold">
                  ⚠️ {cancelError}
                </div>
              )}

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setCancelModalOpen(false)}
                  className="flex-1 h-11 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs transition-all"
                >
                  Keep Deduction
                </button>
                <button
                  type="submit"
                  disabled={cancelling}
                  className="flex-1 h-11 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-md shadow-rose-200 transition-all flex items-center justify-center gap-1.5"
                >
                  {cancelling ? 'Reversing...' : 'Confirm Reversal'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default RMDeduction;
