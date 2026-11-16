import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/axios';
import TablePagination from '../components/common/TablePagination';
import SearchableSelect from '../components/SearchableSelect';
import ProductSelectWithCode from '../components/ProductSelectWithCode';
import SearchInput from '../components/common/SearchInput';
import { useAuth } from '../context/AuthContext';
import { useSSE } from '../context/SSEContext';


// Helper to match a raw material by category to the selected finished product
const findMaterialByCategory = (catName, selectedProduct, rawMaterialsList) => {
  if (!catName || !rawMaterialsList || rawMaterialsList.length === 0) return null;
  const targetCat = catName.toLowerCase().trim();
  const catMaterials = rawMaterialsList.filter(
    m => String(m.category_name || '').toLowerCase().trim() === targetCat
  );
  if (catMaterials.length === 0) return null;

  if (selectedProduct?.name) {
    const prodName = selectedProduct.name.toLowerCase().trim();
    // 1. Try exact match
    const exact = catMaterials.find(m => m.sub_product_name.toLowerCase().trim() === prodName);
    if (exact) return exact;

    // 2. Try partial match
    const partial = catMaterials.find(m => 
      prodName.includes(m.sub_product_name.toLowerCase().trim()) ||
      m.sub_product_name.toLowerCase().trim().includes(prodName)
    );
    if (partial) return partial;

    // 3. Match volume (e.g. 1L, 500ml, 2L, 250ml, 300ml, 200ml, 600ml)
    const volMatch = prodName.match(/(\d+\s*(?:ml|l|ltr))/i);
    if (volMatch) {
      const vol = volMatch[1].replace(/\s+/g, '').toLowerCase();
      const byVol = catMaterials.find(m => m.sub_product_name.toLowerCase().replace(/\s+/g, '').includes(vol));
      if (byVol) return byVol;
    }

    // 4. For caps, match color if in product name (e.g. pink, green)
    if (targetCat === 'caps') {
      if (prodName.includes('pink')) {
        const pinkCap = catMaterials.find(m => m.sub_product_name.toLowerCase().includes('pink'));
        if (pinkCap) return pinkCap;
      }
      if (prodName.includes('green')) {
        const greenCap = catMaterials.find(m => m.sub_product_name.toLowerCase().includes('green'));
        if (greenCap) return greenCap;
      }
      const defaultCap = catMaterials.find(m => m.sub_product_name.toLowerCase().includes('kemps white')) || catMaterials[0];
      if (defaultCap) return defaultCap;
    }
  }

  // Fallback to first material in category
  return catMaterials[0] || null;
};


const Production = () => {
  const navigate = useNavigate();
  const { canCreate, canUpdate, canDelete } = useAuth();

  // Data states
  const [batches, setBatches] = useState([]);
  const [summary, setSummary] = useState({
    totalBoxes: 0,
    totalBottles: 0,
    totalRuns: 0
  });
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [todayDateStr, setTodayDateStr] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [density, setDensity] = useState('medium');

  // Dropdown options
  const [finishedProducts, setFinishedProducts] = useState([]);
  const [rawMaterials, setRawMaterials] = useState([]);

  // Toggled form view
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingBatchId, setEditingBatchId] = useState(null);

  // Modal states
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [isViewModalOpen, setIsViewModalOpen] = useState(false);
  const [deletingBatchId, setDeletingBatchId] = useState(null);
  const [viewingBatch, setViewingBatch] = useState(null);
  const [viewingBatchMaterials, setViewingBatchMaterials] = useState([]);

  // Form states
  const [batchInfo, setBatchInfo] = useState({
    productionDate: '',
    productId: '',
    productionBoxes: '',
    bottlesPerBox: '',
    batchNo: '',
    mfgDate: '',
    expiryDate: '',
    startTime: '',
    endTime: ''
  });

  // 4 Fixed Material Rows: Bottles, Caps, Labels, Handles
  const [fixedMaterials, setFixedMaterials] = useState({
    bottles: { rawMaterialId: '', wastage: '' },
    caps: { rawMaterialId: '', wastage: '' },
    labels: { rawMaterialId: '', wastage: '' },
    handles: { rawMaterialId: '', wastage: '' }
  });

  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [formSuccess, setFormSuccess] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [ledgerStocks, setLedgerStocks] = useState({});

  useEffect(() => {
    const fetchLedgerStocks = async () => {
      if (!batchInfo.productionDate) {
        setLedgerStocks({});
        return;
      }
      try {
        const res = await api.get('/raw-material-ledger/day', {
          params: { date: batchInfo.productionDate }
        });
        if (res.data.ok) {
          const stocks = {};
          (res.data.items || []).forEach(item => {
            const key = `${item.raw_material_id}-${item.unit}`;
            stocks[key] = item.closing_stock;
          });
          setLedgerStocks(stocks);
        }
      } catch (err) {
        console.error('Failed to fetch ledger stocks for production date:', err);
      }
    };

    fetchLedgerStocks();
  }, [batchInfo.productionDate]);

  useEffect(() => {
    fetchTodayBatches();
    fetchDropdowns();
  }, [searchQuery]);

  useSSE('PRODUCTION_ADDED', () => fetchTodayBatches());

  const fetchTodayBatches = async () => {
    try {
      setLoading(true);
      const res = await api.get('/production/today', {
        params: { search: searchQuery }
      });
      if (res.data.ok) {
        setBatches(res.data.batches || []);
        setSummary(res.data.summary || { totalBoxes: 0, totalBottles: 0, totalRuns: 0 });
        if (res.data.todayStr) {
          setTodayDateStr(res.data.todayStr);
        }
      }
    } catch (err) {
      console.error('Failed to fetch today\'s production runs:', err);
    } finally {
      setLoading(false);
    }
  };

  const fetchDropdowns = async () => {
    try {
      const fpRes = await api.get('/finished-products', { params: { limit: 100 } });
      const rmRes = await api.get('/raw-materials', { params: { limit: 500 } });
      if (fpRes.data.ok) setFinishedProducts(fpRes.data.products || []);
      if (rmRes.data.ok) setRawMaterials(rmRes.data.materials || []);
    } catch (err) {
      console.error('Failed to fetch dropdown products:', err);
    }
  };

  const calculateExpiryDate = (mfgDateStr) => {
    if (!mfgDateStr) return '';
    const date = new Date(mfgDateStr);
    date.setMonth(date.getMonth() + 6);
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  };

  // Auto-resolve fixed materials when productId changes
  const applyProductMaterials = (selectedProductId, currentFixed = {}) => {
    if (!selectedProductId || rawMaterials.length === 0) return;
    const prod = finishedProducts.find(p => p.id === parseInt(selectedProductId, 10));
    if (!prod) return;

    const bMat = findMaterialByCategory('bottles', prod, rawMaterials);
    const cMat = findMaterialByCategory('caps', prod, rawMaterials);
    const lMat = findMaterialByCategory('labels', prod, rawMaterials);
    const is2L = prod.name.toLowerCase().includes('2l') || prod.name.toLowerCase().includes('2 l');
    const hMat = is2L ? findMaterialByCategory('handles', prod, rawMaterials) : null;

    setFixedMaterials(prev => ({
      bottles: { ...prev.bottles, rawMaterialId: currentFixed.bottles?.rawMaterialId || bMat?.id || prev.bottles.rawMaterialId },
      caps: { ...prev.caps, rawMaterialId: currentFixed.caps?.rawMaterialId || cMat?.id || prev.caps.rawMaterialId },
      labels: { ...prev.labels, rawMaterialId: currentFixed.labels?.rawMaterialId || lMat?.id || prev.labels.rawMaterialId },
      handles: { ...prev.handles, rawMaterialId: currentFixed.handles?.rawMaterialId !== undefined ? currentFixed.handles.rawMaterialId : (hMat ? hMat.id : '') }
    }));
  };

  const handleProductSelect = (selectedProductId) => {
    setBatchInfo(prev => ({ ...prev, productId: selectedProductId }));
    applyProductMaterials(selectedProductId);
  };

  const handleOpenAdd = () => {
    setFormError('');
    setFormSuccess('');
    setFieldErrors({});
    setEditingBatchId(null);

    // Get today formatted
    const now = new Date();
    const offset = now.getTimezoneOffset();
    const istDate = new Date(now.getTime() + (330 + offset) * 60000);
    const yyyy = istDate.getFullYear();
    const mm = String(istDate.getMonth() + 1).padStart(2, '0');
    const dd = String(istDate.getDate()).padStart(2, '0');
    const todayFormatted = `${yyyy}-${mm}-${dd}`;

    setBatchInfo({
      productionDate: todayFormatted,
      productId: '',
      productionBoxes: '',
      bottlesPerBox: '',
      batchNo: '',
      mfgDate: todayFormatted,
      expiryDate: calculateExpiryDate(todayFormatted),
      startTime: '',
      endTime: ''
    });
    setFixedMaterials({
      bottles: { rawMaterialId: '', wastage: '' },
      caps: { rawMaterialId: '', wastage: '' },
      labels: { rawMaterialId: '', wastage: '' },
      handles: { rawMaterialId: '', wastage: '' }
    });
    setIsFormOpen(true);
  };

  const handleOpenEdit = async (batch) => {
    setFormError('');
    setFormSuccess('');
    setFieldErrors({});
    setEditingBatchId(batch.id);

    try {
      const res = await api.get(`/production/${batch.id}`);
      if (res.data.ok) {
        const b = res.data.batch;
        setBatchInfo({
          productionDate: b.production_date,
          productId: b.finished_product_id,
          productionBoxes: b.production_boxes,
          bottlesPerBox: b.bottles_per_box,
          batchNo: b.batch_no || '',
          mfgDate: b.mfg_date,
          expiryDate: b.expiry_date,
          startTime: b.start_time || '',
          endTime: b.end_time || ''
        });

        // Pre-fill fixed materials from saved data
        const mats = res.data.materials || [];
        const bItem = mats.find(m => (m.category_name || '').toLowerCase().trim() === 'bottles');
        const cItem = mats.find(m => (m.category_name || '').toLowerCase().trim() === 'caps');
        const lItem = mats.find(m => (m.category_name || '').toLowerCase().trim() === 'labels');
        const hItem = mats.find(m => (m.category_name || '').toLowerCase().trim() === 'handles');

        const prod = finishedProducts.find(p => p.id === parseInt(b.finished_product_id, 10));
        const defB = bItem?.raw_material_id || (findMaterialByCategory('bottles', prod, rawMaterials)?.id || '');
        const defC = cItem?.raw_material_id || (findMaterialByCategory('caps', prod, rawMaterials)?.id || '');
        const defL = lItem?.raw_material_id || (findMaterialByCategory('labels', prod, rawMaterials)?.id || '');
        const defH = hItem?.raw_material_id || '';

        setFixedMaterials({
          bottles: {
            rawMaterialId: defB,
            wastage: bItem && bItem.wastage !== null && bItem.wastage !== undefined ? String(Math.round(bItem.wastage)) : ''
          },
          caps: {
            rawMaterialId: defC,
            wastage: cItem && cItem.wastage !== null && cItem.wastage !== undefined ? String(Math.round(cItem.wastage)) : ''
          },
          labels: {
            rawMaterialId: defL,
            wastage: lItem && lItem.wastage !== null && lItem.wastage !== undefined ? String(Math.round(lItem.wastage)) : ''
          },
          handles: {
            rawMaterialId: defH,
            wastage: hItem && hItem.wastage !== null && hItem.wastage !== undefined ? String(Math.round(hItem.wastage)) : ''
          }
        });

        setIsFormOpen(true);
      } else {
        alert(res.data.error || 'Failed to fetch batch data.');
      }
    } catch (err) {
      console.error(err);
      alert('Failed to load batch detail.');
    }
  };

  const handleCloseForm = () => {
    setIsFormOpen(false);
    setEditingBatchId(null);
  };

  const handleInfoChange = (e) => {
    const { name, value } = e.target;
    setBatchInfo(prev => {
      const updated = { ...prev, [name]: value };
      if (name === 'mfgDate') {
        updated.expiryDate = calculateExpiryDate(value);
      }
      return updated;
    });
  };

  const handleWastageChange = (materialKey, val) => {
    if (fieldErrors[`${materialKey}Wastage`]) {
      setFieldErrors(prev => {
        const next = { ...prev };
        delete next[`${materialKey}Wastage`];
        return next;
      });
    }
    setFixedMaterials(prev => ({
      ...prev,
      [materialKey]: {
        ...prev[materialKey],
        wastage: val
      }
    }));
  };

  const handleMaterialSelect = (materialKey, rawMaterialId) => {
    setFixedMaterials(prev => ({
      ...prev,
      [materialKey]: {
        ...prev[materialKey],
        rawMaterialId: rawMaterialId ? parseInt(rawMaterialId, 10) : ''
      }
    }));
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setFormError('');
    setFormSuccess('');
    const newFieldErrors = {};

    const { productionDate, productId, productionBoxes, bottlesPerBox, mfgDate, expiryDate } = batchInfo;

    if (!productionDate) return setFormError('Production Date is required.');
    if (!productId) return setFormError('Product is required.');
    if (parseInt(productionBoxes, 10) <= 0) return setFormError('Boxes must be greater than 0.');
    if (parseInt(bottlesPerBox, 10) <= 0) return setFormError('Bottles per box must be greater than 0.');
    if (!mfgDate) return setFormError('MFG Date is required.');
    if (!expiryDate) return setFormError('Expiry Date is required.');

    // Bottles, Caps, Labels wastage: required. Show red error message and block form submit if empty. 0 is valid.
    const isBottlesEmpty = fixedMaterials.bottles.wastage === '' || fixedMaterials.bottles.wastage === null || fixedMaterials.bottles.wastage === undefined;
    const isCapsEmpty = fixedMaterials.caps.wastage === '' || fixedMaterials.caps.wastage === null || fixedMaterials.caps.wastage === undefined;
    const isLabelsEmpty = fixedMaterials.labels.wastage === '' || fixedMaterials.labels.wastage === null || fixedMaterials.labels.wastage === undefined;

    if (isBottlesEmpty) newFieldErrors.bottlesWastage = 'Bottles wastage is required';
    if (isCapsEmpty) newFieldErrors.capsWastage = 'Caps wastage is required';
    if (isLabelsEmpty) newFieldErrors.labelsWastage = 'Labels wastage is required';

    if (Object.keys(newFieldErrors).length > 0) {
      setFieldErrors(newFieldErrors);
      const firstError = Object.values(newFieldErrors)[0];
      setFormError(firstError);
      return;
    }

    if (!fixedMaterials.bottles.rawMaterialId) {
      return setFormError('Please select a valid raw material for Bottles.');
    }
    if (!fixedMaterials.caps.rawMaterialId) {
      return setFormError('Please select a valid raw material for Caps.');
    }
    if (!fixedMaterials.labels.rawMaterialId) {
      return setFormError('Please select a valid raw material for Labels.');
    }

    const boxes = parseInt(productionBoxes, 10) || 0;
    const perBox = parseInt(bottlesPerBox, 10) || 0;
    const computedTotalQty = boxes * perBox;

    // Build payload materialsUsed
    const materialsPayload = [
      {
        rawMaterialId: parseInt(fixedMaterials.bottles.rawMaterialId, 10),
        quantity: computedTotalQty,
        wastage: parseInt(fixedMaterials.bottles.wastage, 10) || 0
      },
      {
        rawMaterialId: parseInt(fixedMaterials.caps.rawMaterialId, 10),
        quantity: computedTotalQty,
        wastage: parseInt(fixedMaterials.caps.wastage, 10) || 0
      },
      {
        rawMaterialId: parseInt(fixedMaterials.labels.rawMaterialId, 10),
        quantity: computedTotalQty,
        wastage: parseInt(fixedMaterials.labels.wastage, 10) || 0
      }
    ];

    // Handles: optional. If left empty, save as 0.
    if (fixedMaterials.handles.rawMaterialId) {
      const handlesWastageVal = (fixedMaterials.handles.wastage === '' || fixedMaterials.handles.wastage === null || fixedMaterials.handles.wastage === undefined)
        ? 0
        : (parseInt(fixedMaterials.handles.wastage, 10) || 0);

      materialsPayload.push({
        rawMaterialId: parseInt(fixedMaterials.handles.rawMaterialId, 10),
        quantity: computedTotalQty,
        wastage: handlesWastageVal
      });
    }

    setIsSaving(true);
    try {
      const payload = {
        productionDate,
        productId: parseInt(productId, 10),
        productionBoxes: boxes,
        bottlesPerBox: perBox,
        batchNo: batchInfo.batchNo,
        mfgDate,
        expiryDate,
        startTime: batchInfo.startTime,
        endTime: batchInfo.endTime,
        materialsUsed: materialsPayload
      };

      let res;
      if (editingBatchId) {
        res = await api.put(`/production/${editingBatchId}`, payload);
      } else {
        res = await api.post('/production', payload);
      }

      if (res.data.ok) {
        setFormSuccess(editingBatchId ? 'Production run updated successfully!' : 'Production run recorded successfully!');
        setTimeout(() => {
          handleCloseForm();
          fetchTodayBatches();
        }, 1000);
      } else {
        setFormError(res.data.error || 'Failed to save production batch.');
      }
    } catch (err) {
      setFormError(err.response?.data?.error || err.message || 'An error occurred.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleOpenView = async (batch) => {
    try {
      const res = await api.get(`/production/${batch.id}`);
      if (res.data.ok) {
        setViewingBatch(res.data.batch);
        setViewingBatchMaterials(res.data.materials || []);
        setIsViewModalOpen(true);
      } else {
        alert(res.data.error || 'Failed to fetch batch data.');
      }
    } catch (err) {
      console.error(err);
      alert('Failed to retrieve batch details.');
    }
  };

  const confirmDelete = (batchId) => {
    setDeletingBatchId(batchId);
    setIsDeleteModalOpen(true);
  };

  const handleDelete = async () => {
    if (!deletingBatchId) return;
    try {
      const res = await api.delete(`/production/${deletingBatchId}`);
      if (res.data.ok) {
        setIsDeleteModalOpen(false);
        setDeletingBatchId(null);
        fetchTodayBatches();
      } else {
        alert(res.data.error || 'Failed to delete record.');
      }
    } catch (err) {
      alert(`Delete failed: ${err.message}`);
    }
  };

  const formatDateDDMMYYYY = (dateStr) => {
    if (!dateStr) return '—';
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
    const date = new Date(dateStr);
    const dd = String(date.getDate()).padStart(2, '0');
    const yyyy = date.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
  };

  const bottlesMaterials = rawMaterials.filter(m => (m.category_name || '').toLowerCase().trim() === 'bottles');
  const capsMaterials = rawMaterials.filter(m => (m.category_name || '').toLowerCase().trim() === 'caps');
  const labelsMaterials = rawMaterials.filter(m => (m.category_name || '').toLowerCase().trim() === 'labels');
  const handlesMaterials = rawMaterials.filter(m => (m.category_name || '').toLowerCase().trim() === 'handles');
  const computedQty = (parseInt(batchInfo.productionBoxes, 10) || 0) * (parseInt(batchInfo.bottlesPerBox, 10) || 0);

  return (
    <>
      {isFormOpen ? (
        <div className="space-y-6 animate-fade-in max-w-4xl mx-auto pb-12">
          {/* Back button */}
          <div className="flex justify-start">
            <button 
              type="button" 
              onClick={handleCloseForm}
              className="px-4 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm"
            >
              <span>←</span> Back
            </button>
          </div>

          {/* Heading */}
          <div>
            <h1 className="text-2xl font-black text-slate-800 tracking-tight uppercase">
              {editingBatchId ? 'EDIT PRODUCTION FORM' : 'PRODUCTION FORM'}
            </h1>
            <p className="text-slate-500 text-xs font-semibold mt-1">Log daily production batch details</p>
          </div>

          {/* Form Body */}
          <form onSubmit={handleSave} className="space-y-6">
            
            {/* BATCH INFORMATION */}
            <div className="border border-slate-200/80 rounded-2xl bg-white p-5 space-y-4 shadow-sm">
              <div className="text-[11px] font-black text-slate-450 uppercase tracking-widest border-b border-slate-100 pb-2.5 flex items-center gap-1.5">
                <span>🏭</span> BATCH INFORMATION
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Production Date */}
                <div className="space-y-1.5">
                  <label className="text-[12px] font-bold text-slate-500 block uppercase tracking-wider">
                    Production Date *
                  </label>
                  <input 
                    type="date"
                    name="productionDate"
                    value={batchInfo.productionDate}
                    onChange={handleInfoChange}
                    className="w-full h-11 px-4 rounded-xl border border-slate-200 bg-white text-slate-700 focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all outline-none text-sm font-medium"
                    required
                  />
                </div>

                {/* Product */}
                <div className="space-y-1.5">
                  <label className="text-[12px] font-bold text-slate-500 block uppercase tracking-wider">
                    Product *
                  </label>
                  <ProductSelectWithCode
                    products={finishedProducts}
                    value={batchInfo.productId}
                    onChange={(val) => handleProductSelect(val)}
                    onNextFocus={() => {
                      const nextEl = document.getElementById('production-boxes-input');
                      if (nextEl) {
                        nextEl.focus();
                        nextEl.select();
                      }
                    }}
                    placeholder="Select Product"
                    searchPlaceholder="Search product or code..."
                  />
                </div>

                {/* Production Boxes */}
                <div className="space-y-1.5">
                  <label className="text-[12px] font-bold text-slate-500 block uppercase tracking-wider">
                    Production Boxes *
                  </label>
                  <input 
                    id="production-boxes-input"
                    type="number"
                    name="productionBoxes"
                    value={batchInfo.productionBoxes}
                    onChange={handleInfoChange}
                    placeholder="0"
                    className="w-full h-11 px-4 rounded-xl border border-slate-200 bg-white text-slate-700 focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all outline-none text-sm font-medium"
                    required
                  />
                </div>

                {/* Bottles per Box */}
                <div className="space-y-1.5">
                  <label className="text-[12px] font-bold text-slate-500 block uppercase tracking-wider">
                    Bottles per Box *
                  </label>
                  <input 
                    type="number"
                    name="bottlesPerBox"
                    value={batchInfo.bottlesPerBox}
                    onChange={handleInfoChange}
                    placeholder="0"
                    className="w-full h-11 px-4 rounded-xl border border-slate-200 bg-white text-slate-700 focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all outline-none text-sm font-medium"
                    required
                  />
                </div>

                {/* Batch No */}
                <div className="space-y-1.5">
                  <label className="text-[12px] font-bold text-slate-550 block uppercase tracking-wider">
                    Batch No
                  </label>
                  <input 
                    type="text"
                    name="batchNo"
                    value={batchInfo.batchNo}
                    onChange={handleInfoChange}
                    placeholder="e.g. B-2026-001"
                    className="w-full h-11 px-4 rounded-xl border border-slate-200 bg-white text-slate-700 focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all outline-none text-sm font-medium"
                  />
                </div>

                {/* MFG Date */}
                <div className="space-y-1.5">
                  <label className="text-[12px] font-bold text-slate-550 block uppercase tracking-wider">
                    MFG Date
                  </label>
                  <input 
                    type="date"
                    name="mfgDate"
                    value={batchInfo.mfgDate}
                    onChange={handleInfoChange}
                    className="w-full h-11 px-4 rounded-xl border border-slate-200 bg-white text-slate-700 focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all outline-none text-sm font-medium"
                  />
                </div>

                {/* Expiry Date */}
                <div className="space-y-1.5">
                  <label className="text-[12px] font-bold text-slate-550 block uppercase tracking-wider">
                    Expiry Date
                  </label>
                  <input 
                    type="date"
                    name="expiryDate"
                    value={batchInfo.expiryDate}
                    readOnly
                    className="w-full h-11 px-4 rounded-xl border border-slate-200 bg-slate-50 text-slate-500 outline-none text-sm font-semibold cursor-not-allowed"
                  />
                  <span className="text-[10px] font-bold text-slate-450 mt-1 block">
                    Auto calculated as 6 months from MFG Date
                  </span>
                </div>

                {/* Start Time */}
                <div className="space-y-1.5">
                  <label className="text-[12px] font-bold text-slate-550 block uppercase tracking-wider">
                    Start Time
                  </label>
                  <input 
                    type="text"
                    name="startTime"
                    value={batchInfo.startTime}
                    onChange={handleInfoChange}
                    placeholder="e.g. 10:00 AM"
                    className="w-full h-11 px-4 rounded-xl border border-slate-200 bg-white text-slate-700 focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all outline-none text-sm font-medium"
                  />
                </div>

                {/* End Time */}
                <div className="space-y-1.5 col-span-1 md:col-span-2">
                  <label className="text-[12px] font-bold text-slate-550 block uppercase tracking-wider">
                    End Time
                  </label>
                  <input 
                    type="text"
                    name="endTime"
                    value={batchInfo.endTime}
                    onChange={handleInfoChange}
                    placeholder="e.g. 06:00 PM"
                    className="w-full h-11 md:w-[calc(50%-8px)] px-4 rounded-xl border border-slate-200 bg-white text-slate-700 focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all outline-none text-sm font-medium"
                  />
                </div>
              </div>
            </div>

            {/* MATERIAL USAGE */}
            <div className="border border-slate-200/80 rounded-2xl bg-white p-5 space-y-4 shadow-sm">
              <div className="text-[11px] font-black text-slate-450 uppercase tracking-widest border-b border-slate-100 pb-2.5 flex items-center gap-1.5">
                <span>📦</span> MATERIAL USAGE
              </div>

              <p className="text-[11px] font-semibold text-slate-450 italic">
                Qty is auto-calculated from Boxes × Bottles per Box. Enter wastage manually.
              </p>

              <div className="space-y-4 pt-1">
                {/* 1. Bottles Row */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Bottles Qty */}
                  <div className="space-y-1.5">
                    <div className="flex justify-between items-center gap-2 min-h-[36px]">
                      <label className="text-[12px] font-bold text-slate-500 block uppercase tracking-wider shrink-0">
                        Bottles Qty (pcs) <span className="text-red-500">*</span>
                      </label>
                      {bottlesMaterials.length > 0 && (
                        <select
                          value={fixedMaterials.bottles.rawMaterialId || ''}
                          onChange={(e) => handleMaterialSelect('bottles', e.target.value)}
                          className="text-xs sm:text-[13px] font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-xl px-3 py-1.5 outline-none min-w-[150px] max-w-[260px] truncate cursor-pointer transition-all shadow-xs focus:border-primary focus:ring-2 focus:ring-primary/20"
                          title="Select bottle raw material"
                        >
                          {bottlesMaterials.map(m => (
                            <option key={m.id} value={m.id}>{m.sub_product_name}</option>
                          ))}
                        </select>
                      )}
                    </div>
                    <input 
                      type="text"
                      value={computedQty}
                      readOnly
                      className="w-full h-11 px-4 rounded-xl border border-slate-200 bg-slate-50 text-slate-500 outline-none text-sm font-semibold cursor-not-allowed"
                    />
                  </div>

                  {/* Bottles Wastage */}
                  <div className="space-y-1.5">
                    <div className="flex items-center min-h-[36px]">
                      <label className="text-[12px] font-bold text-slate-500 block uppercase tracking-wider">
                        Bottles Wastage (pcs) <span className="text-red-500">*</span>
                      </label>
                    </div>
                    <input 
                      type="number"
                      min="0"
                      step="1"
                      placeholder="0"
                      value={fixedMaterials.bottles.wastage}
                      onChange={(e) => handleWastageChange('bottles', e.target.value)}
                      className={`w-full h-11 px-4 rounded-xl border ${
                        fieldErrors.bottlesWastage ? 'border-red-400 bg-red-50/20 text-red-900 focus:border-red-500 focus:ring-4 focus:ring-red-100' : 'border-slate-200 bg-white text-slate-700 focus:border-primary focus:ring-4 focus:ring-primary/10'
                      } transition-all outline-none text-sm font-medium`}
                    />
                    {fieldErrors.bottlesWastage && (
                      <p className="text-[11px] font-bold text-red-500 mt-1">
                        ⚠️ {fieldErrors.bottlesWastage}
                      </p>
                    )}
                  </div>
                </div>

                {/* 2. Caps Row */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Caps Qty */}
                  <div className="space-y-1.5">
                    <div className="flex justify-between items-center gap-2 min-h-[36px]">
                      <label className="text-[12px] font-bold text-slate-500 block uppercase tracking-wider shrink-0">
                        Caps Qty (pcs) <span className="text-red-500">*</span>
                      </label>
                      {capsMaterials.length > 0 && (
                        <select
                          value={fixedMaterials.caps.rawMaterialId || ''}
                          onChange={(e) => handleMaterialSelect('caps', e.target.value)}
                          className="text-xs sm:text-[13px] font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-xl px-3 py-1.5 outline-none min-w-[150px] max-w-[260px] truncate cursor-pointer transition-all shadow-xs focus:border-primary focus:ring-2 focus:ring-primary/20"
                          title="Select cap raw material"
                        >
                          {capsMaterials.map(m => (
                            <option key={m.id} value={m.id}>{m.sub_product_name}</option>
                          ))}
                        </select>
                      )}
                    </div>
                    <input 
                      type="text"
                      value={computedQty}
                      readOnly
                      className="w-full h-11 px-4 rounded-xl border border-slate-200 bg-slate-50 text-slate-500 outline-none text-sm font-semibold cursor-not-allowed"
                    />
                  </div>

                  {/* Caps Wastage */}
                  <div className="space-y-1.5">
                    <div className="flex items-center min-h-[36px]">
                      <label className="text-[12px] font-bold text-slate-500 block uppercase tracking-wider">
                        Caps Wastage (pcs) <span className="text-red-500">*</span>
                      </label>
                    </div>
                    <input 
                      type="number"
                      min="0"
                      step="1"
                      placeholder="0"
                      value={fixedMaterials.caps.wastage}
                      onChange={(e) => handleWastageChange('caps', e.target.value)}
                      className={`w-full h-11 px-4 rounded-xl border ${
                        fieldErrors.capsWastage ? 'border-red-400 bg-red-50/20 text-red-900 focus:border-red-500 focus:ring-4 focus:ring-red-100' : 'border-slate-200 bg-white text-slate-700 focus:border-primary focus:ring-4 focus:ring-primary/10'
                      } transition-all outline-none text-sm font-medium`}
                    />
                    {fieldErrors.capsWastage && (
                      <p className="text-[11px] font-bold text-red-500 mt-1">
                        ⚠️ {fieldErrors.capsWastage}
                      </p>
                    )}
                  </div>
                </div>

                {/* 3. Labels Row */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Labels Qty */}
                  <div className="space-y-1.5">
                    <div className="flex justify-between items-center gap-2 min-h-[36px]">
                      <label className="text-[12px] font-bold text-slate-500 block uppercase tracking-wider shrink-0">
                        Labels Qty (pcs) <span className="text-red-500">*</span>
                      </label>
                      {labelsMaterials.length > 0 && (
                        <select
                          value={fixedMaterials.labels.rawMaterialId || ''}
                          onChange={(e) => handleMaterialSelect('labels', e.target.value)}
                          className="text-xs sm:text-[13px] font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-xl px-3 py-1.5 outline-none min-w-[150px] max-w-[260px] truncate cursor-pointer transition-all shadow-xs focus:border-primary focus:ring-2 focus:ring-primary/20"
                          title="Select label raw material"
                        >
                          {labelsMaterials.map(m => (
                            <option key={m.id} value={m.id}>{m.sub_product_name}</option>
                          ))}
                        </select>
                      )}
                    </div>
                    <input 
                      type="text"
                      value={computedQty}
                      readOnly
                      className="w-full h-11 px-4 rounded-xl border border-slate-200 bg-slate-50 text-slate-500 outline-none text-sm font-semibold cursor-not-allowed"
                    />
                  </div>

                  {/* Labels Wastage */}
                  <div className="space-y-1.5">
                    <div className="flex items-center min-h-[36px]">
                      <label className="text-[12px] font-bold text-slate-500 block uppercase tracking-wider">
                        Labels Wastage (pcs) <span className="text-red-500">*</span>
                      </label>
                    </div>
                    <input 
                      type="number"
                      min="0"
                      step="1"
                      placeholder="0"
                      value={fixedMaterials.labels.wastage}
                      onChange={(e) => handleWastageChange('labels', e.target.value)}
                      className={`w-full h-11 px-4 rounded-xl border ${
                        fieldErrors.labelsWastage ? 'border-red-400 bg-red-50/20 text-red-900 focus:border-red-500 focus:ring-4 focus:ring-red-100' : 'border-slate-200 bg-white text-slate-700 focus:border-primary focus:ring-4 focus:ring-primary/10'
                      } transition-all outline-none text-sm font-medium`}
                    />
                    {fieldErrors.labelsWastage && (
                      <p className="text-[11px] font-bold text-red-500 mt-1">
                        ⚠️ {fieldErrors.labelsWastage}
                      </p>
                    )}
                  </div>
                </div>

                {/* 4. Handles Row (Optional) */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Handles Qty */}
                  <div className="space-y-1.5">
                    <div className="flex justify-between items-center gap-2 min-h-[36px]">
                      <label className="text-[12px] font-bold text-slate-500 block uppercase tracking-wider shrink-0">
                        Handles Qty (pcs) <span className="text-slate-400 font-medium lowercase text-[11px]">(optional)</span>
                      </label>
                      {handlesMaterials.length > 0 && (
                        <select
                          value={fixedMaterials.handles.rawMaterialId || ''}
                          onChange={(e) => handleMaterialSelect('handles', e.target.value)}
                          className="text-xs sm:text-[13px] font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-xl px-3 py-1.5 outline-none min-w-[150px] max-w-[260px] truncate cursor-pointer transition-all shadow-xs focus:border-primary focus:ring-2 focus:ring-primary/20"
                          title="Select handle raw material"
                        >
                          <option value="">-- None / Not Used --</option>
                          {handlesMaterials.map(m => (
                            <option key={m.id} value={m.id}>{m.sub_product_name}</option>
                          ))}
                        </select>
                      )}
                    </div>
                    <input 
                      type="text"
                      value={fixedMaterials.handles.rawMaterialId ? computedQty : '0'}
                      readOnly
                      className="w-full h-11 px-4 rounded-xl border border-slate-200 bg-slate-50 text-slate-500 outline-none text-sm font-semibold cursor-not-allowed"
                    />
                  </div>

                  {/* Handles Wastage */}
                  <div className="space-y-1.5">
                    <div className="flex items-center min-h-[36px]">
                      <label className="text-[12px] font-bold text-slate-500 block uppercase tracking-wider">
                        Handles Wastage (pcs) <span className="text-slate-400 font-medium lowercase text-[11px]">(optional)</span>
                      </label>
                    </div>
                    <input 
                      type="number"
                      min="0"
                      step="1"
                      placeholder="0"
                      disabled={!fixedMaterials.handles.rawMaterialId}
                      value={fixedMaterials.handles.wastage}
                      onChange={(e) => handleWastageChange('handles', e.target.value)}
                      className={`w-full h-11 px-4 rounded-xl border border-slate-200 ${
                        !fixedMaterials.handles.rawMaterialId ? 'bg-slate-50 text-slate-400 cursor-not-allowed' : 'bg-white text-slate-700 focus:border-primary focus:ring-4 focus:ring-primary/10'
                      } transition-all outline-none text-sm font-medium`}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Error/Success Feedbacks */}
            {formError && (
              <div className="bg-red-50 text-red-600 px-4 py-3 rounded-xl text-xs font-semibold border border-red-100">
                ⚠️ {formError}
              </div>
            )}
            {formSuccess && (
              <div className="bg-emerald-50 text-emerald-600 px-4 py-3 rounded-xl text-xs font-semibold border border-emerald-100">
                ✅ {formSuccess}
              </div>
            )}

            {/* Form Action buttons */}
            <div className="flex gap-4 pt-4">
              <button
                type="submit"
                disabled={isSaving}
                className="btn-premium btn-primary-premium flex-[2] h-14 text-sm font-bold uppercase tracking-wider"
              >
                {isSaving ? <span className="loading loading-spinner"></span> : (editingBatchId ? 'Update Production' : 'Save Production')}
              </button>
              <button
                type="button"
                onClick={handleCloseForm}
                className="btn-premium bg-white text-slate-500 hover:bg-slate-50 border border-slate-200 flex-1 h-14 text-sm font-bold uppercase tracking-wider"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      ) : (
        <div className="space-y-6 animate-fade-in max-w-5xl mx-auto pb-12">
          
          {/* HEADER SECTION */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl font-black text-slate-800 tracking-tight uppercase">PRODUCTION</h1>
              <p className="text-slate-500 text-sm font-medium mt-1">Log final product outputs and automatically calculate material counts</p>
            </div>
            <div className="flex items-center gap-3">
              {canCreate('production') && (
                <button 
                  onClick={handleOpenAdd}
                  className="btn-premium btn-primary-premium h-12"
                >
                  <span className="text-xl">+</span> Add Production
                </button>
              )}
              <button 
                onClick={() => navigate('/production-history')}
                className="btn-premium bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs px-4 h-12"
              >
                Production History
              </button>
            </div>
          </div>

          {/* STATISTICS CARDS */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Boxes */}
            <div className="card-premium flex items-center justify-between p-5">
              <div>
                <p className="text-[10px] font-black text-slate-450 uppercase tracking-widest">Boxes Produced</p>
                <h3 className="text-xl font-extrabold text-slate-800 mt-1.5">
                  {summary.totalBoxes.toLocaleString('en-IN')} boxes
                </h3>
              </div>
              <div className="w-10 h-10 bg-blue-50 text-primary rounded-xl flex items-center justify-center text-lg border border-blue-100 shrink-0">
                📦
              </div>
            </div>

            {/* Bottles */}
            <div className="card-premium flex items-center justify-between p-5">
              <div>
                <p className="text-[10px] font-black text-slate-450 uppercase tracking-widest">Bottles Blown</p>
                <h3 className="text-xl font-extrabold text-slate-800 mt-1.5">
                  {summary.totalBottles.toLocaleString('en-IN')} pcs
                </h3>
              </div>
              <div className="w-10 h-10 bg-amber-50 text-amber-500 rounded-xl flex items-center justify-center text-lg border border-amber-100 shrink-0">
                🍼
              </div>
            </div>

            {/* Runs count */}
            <div className="card-premium flex items-center justify-between p-5">
              <div>
                <p className="text-[10px] font-black text-slate-450 uppercase tracking-widest">Total Batches</p>
                <h3 className="text-xl font-extrabold text-slate-800 mt-1.5">
                  {summary.totalRuns} {summary.totalRuns === 1 ? 'Run' : 'Runs'}
                </h3>
              </div>
              <div className="w-10 h-10 bg-emerald-50 text-emerald-500 rounded-xl flex items-center justify-center text-lg border border-emerald-100 shrink-0">
                📊
              </div>
            </div>
          </div>

          {/* TODAY'S TABLE DATA */}
          <div className="card-premium">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
              <div className="flex-1 max-w-md">
                <SearchInput
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search today's production batches..."
                />
              </div>
              <div className="text-[12px] font-bold text-slate-400 uppercase tracking-widest bg-slate-50 px-3.5 py-1.5 rounded-lg border border-slate-100">
                Today's Production — {todayDateStr ? formatDateDDMMYYYY(todayDateStr) : formatDateDDMMYYYY(new Date().toISOString().split('T')[0])}
              </div>
            </div>

            {/* Table */}
            <div className="overflow-x-auto rounded-xl border border-slate-100">
              <table className="table table-zebra w-full overflow-hidden">
                <thead className="bg-slate-50 border-b border-slate-100">
                  <tr className="text-slate-500 text-[11px] font-black uppercase tracking-wider">
                    <th className="py-4 px-6 text-left">Batch ID</th>
                    <th className="py-4 px-6 text-left">Date</th>
                    <th className="py-4 px-6 text-left">Product</th>
                    <th className="py-4 px-6 text-left">Production Boxes</th>
                    <th className="py-4 px-6 text-left">Bottles Per Box</th>
                    <th className="py-4 px-6 text-center">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {loading ? (
                    <tr>
                      <td colSpan="6" className="py-20 text-center text-slate-400">
                        <span className="loading loading-spinner text-primary block mx-auto mb-2"></span>
                        Loading today's production...
                      </td>
                    </tr>
                  ) : batches.length === 0 ? (
                    <tr>
                      <td colSpan="6" className="py-20 text-center text-slate-400 font-medium italic">
                        {searchQuery ? "No matching batches found for today." : "No production batches logged today."}
                      </td>
                    </tr>
                  ) : (
                    batches.slice((page - 1) * limit, page * limit).map((b) => (
                      <tr key={b.id} className="hover:bg-blue-50/30 transition-colors">
                        <td className="py-4 px-6 text-[12px] font-mono font-bold text-primary">{b.id}</td>
                        <td className="py-4 px-6 text-[13px] font-medium text-slate-550">{formatDateDDMMYYYY(b.production_date)}</td>
                        <td className="py-4 px-6 text-[13px] font-bold text-slate-700">{b.product_name}</td>
                        <td className="py-4 px-6 text-[13px] font-semibold text-slate-650">{b.production_boxes}</td>
                        <td className="py-4 px-6 text-[13px] font-semibold text-slate-650">{b.bottles_per_box}</td>
                        <td className="py-4 px-6">
                          <div className="flex justify-center gap-2">
                            <button
                              onClick={() => handleOpenView(b)}
                              className="btn btn-ghost btn-xs text-slate-505 hover:bg-slate-100 rounded-lg px-2"
                            >
                              View
                            </button>
                            {canUpdate('production') && (
                              <button
                                onClick={() => handleOpenEdit(b)}
                                className="btn btn-ghost btn-xs text-primary hover:bg-primary/10 rounded-lg px-2"
                              >
                                Edit
                              </button>
                            )}
                            {canDelete('production') && (
                              <button
                                onClick={() => confirmDelete(b.id)}
                                className="btn btn-ghost btn-xs text-red-500 hover:bg-red-50 rounded-lg px-2"
                              >
                                Delete
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {!loading && batches.length > 0 && (
              <TablePagination
                page={page}
                limit={limit}
                total={batches.length}
                onPageChange={setPage}
                onLimitChange={setLimit}
                density={density}
                onDensityChange={setDensity}
              />
            )}
          </div>
        </div>
      )}

      {/* VIEW DETAILS MODAL */}
      {isViewModalOpen && viewingBatch && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/40 backdrop-blur-sm pointer-events-auto">
          <div className="bg-white rounded-3xl shadow-[0_25px_80px_rgba(0,0,0,0.2)] border border-slate-200 w-[600px] max-h-[90vh] flex flex-col overflow-hidden animate-fade-in pointer-events-auto">
            {/* Header */}
            <div className="bg-[#0b1324] p-7 text-white shrink-0 relative">
              <h3 className="text-2xl font-black italic tracking-tight uppercase flex items-center gap-2">
                <span>📋</span> Production Details
              </h3>
              <p className="text-slate-400 text-xs mt-1 font-medium italic">
                Registry ID: {viewingBatch.id}
              </p>
              <button 
                onClick={() => setIsViewModalOpen(false)}
                className="absolute right-7 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/10 flex items-center justify-center text-white hover:bg-white/20 transition-all font-bold"
              >
                ✕
              </button>
            </div>

            {/* Scrollable details */}
            <div className="flex-1 overflow-y-auto p-8 custom-scrollbar space-y-6">
              
              {/* Batch info */}
              <div className="space-y-3">
                <div className="text-[10px] font-black text-slate-450 uppercase tracking-widest border-b border-slate-100 pb-1.5">
                  Batch Information
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm font-medium">
                  <div className="flex justify-between py-1 border-b border-slate-50">
                    <span className="text-slate-400 text-xs uppercase tracking-wider">Date</span>
                    <span className="text-slate-800">{formatDateDDMMYYYY(viewingBatch.production_date)}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-50">
                    <span className="text-slate-400 text-xs uppercase tracking-wider">Product</span>
                    <span className="text-slate-800 font-bold">{viewingBatch.product_name}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-50">
                    <span className="text-slate-400 text-xs uppercase tracking-wider">Boxes</span>
                    <span className="text-slate-800 font-semibold">{viewingBatch.production_boxes} boxes</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-50">
                    <span className="text-slate-400 text-xs uppercase tracking-wider">Bottles / Box</span>
                    <span className="text-slate-800 font-semibold">{viewingBatch.bottles_per_box} pcs</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-50">
                    <span className="text-slate-400 text-xs uppercase tracking-wider">Batch No</span>
                    <span className="text-slate-800">{viewingBatch.batch_no || '—'}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-50">
                    <span className="text-slate-400 text-xs uppercase tracking-wider">MFG Date</span>
                    <span className="text-slate-800">{formatDateDDMMYYYY(viewingBatch.mfg_date)}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-50">
                    <span className="text-slate-400 text-xs uppercase tracking-wider">Expiry Date</span>
                    <span className="text-slate-800">{formatDateDDMMYYYY(viewingBatch.expiry_date)}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-50">
                    <span className="text-slate-400 text-xs uppercase tracking-wider">Timing</span>
                    <span className="text-slate-800">
                      {viewingBatch.start_time || '—'} to {viewingBatch.end_time || '—'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Raw materials */}
              <div className="space-y-3">
                <div className="text-[10px] font-black text-slate-450 uppercase tracking-widest border-b border-slate-100 pb-1.5">
                  Raw Materials Consumed
                </div>
                <div className="overflow-hidden border border-slate-100 rounded-xl">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 text-[10px] font-black text-slate-400 uppercase tracking-wider border-b border-slate-100">
                        <th className="py-2.5 px-4">Material</th>
                        <th className="py-2.5 px-4 text-right">Quantity</th>
                        <th className="py-2.5 px-4 text-right">Wastage</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-50 text-xs font-medium text-slate-705">
                      {viewingBatchMaterials.map(m => (
                        <tr key={m.id}>
                          <td className="py-2 px-4">
                            <div>{m.sub_product_name}</div>
                            <div className="text-[9px] text-slate-400">{m.category_name}</div>
                          </td>
                          <td className="py-2 px-4 text-right font-bold">{m.quantity} {m.unit}</td>
                          <td className="py-2 px-4 text-right text-slate-500">{m.wastage || 0} {m.unit}</td>
                        </tr>
                      ))}
                      {viewingBatchMaterials.length === 0 && (
                        <tr>
                          <td colSpan="3" className="py-4 text-center text-slate-400 italic">
                            No materials recorded for this run.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Other details (Historical Consumables) */}
              {(parseFloat(viewingBatch.ink_qty) > 0 || parseFloat(viewingBatch.solvent_qty) > 0) && (
                <div className="space-y-3">
                  <div className="text-[10px] font-black text-slate-450 uppercase tracking-widest border-b border-slate-100 pb-1.5">
                    Consumables
                  </div>
                  <div className="grid grid-cols-2 gap-4 text-sm font-medium">
                    <div className="flex justify-between py-1 border-b border-slate-50">
                      <span className="text-slate-400 text-xs uppercase tracking-wider">Ink Qty</span>
                      <span className="text-slate-805 font-bold">{viewingBatch.ink_qty}</span>
                    </div>
                    <div className="flex justify-between py-1 border-b border-slate-50">
                      <span className="text-slate-400 text-xs uppercase tracking-wider">Solvent Qty</span>
                      <span className="text-slate-805 font-bold">{viewingBatch.solvent_qty}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="p-7 border-t border-slate-100 bg-white flex shrink-0">
              <button 
                type="button" 
                onClick={() => setIsViewModalOpen(false)}
                className="btn-premium bg-slate-50 hover:bg-slate-100 text-slate-650 border border-slate-200 w-full h-12 text-xs uppercase font-bold"
              >
                Close View
              </button>
            </div>
          </div>
        </div>
      )}

      {/* DELETE CONFIRMATION MODAL */}
      {isDeleteModalOpen && (
        <div className="modal modal-open">
          <div className="modal-box rounded-2xl p-8 max-w-sm border border-slate-200 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="w-14 h-14 bg-red-50 text-red-500 rounded-full flex items-center justify-center text-2xl mx-auto mb-4">
              ⚠️
            </div>
            <h3 className="text-xl font-black text-center text-slate-800">Confirm Deletion</h3>
            <p className="text-center text-slate-505 mt-2 text-sm">
              Are you sure you want to delete production batch record <b>{deletingBatchId}</b>?
              <br/>This will reverse all product additions and raw materials consumption transactions in the stock register.
            </p>
            <div className="flex flex-col gap-2 mt-8">
              <button 
                onClick={handleDelete}
                className="btn-premium bg-red-500 hover:bg-red-600 text-white shadow-lg shadow-red-200"
              >
                Yes, Delete Record
              </button>
              <button 
                onClick={() => setIsDeleteModalOpen(false)}
                className="btn-premium bg-slate-100 text-slate-650 hover:bg-slate-200 font-bold"
              >
                No, Keep Record
              </button>
            </div>
          </div>
          <div className="modal-backdrop bg-slate-900/40 backdrop-blur-sm" onClick={() => setIsDeleteModalOpen(false)}></div>
        </div>
      )}
    </>
  );
};

export default Production;
