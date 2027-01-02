'use strict';

(function (root) {
  const ENGINE_VERSION = '8.0.0';

  const BOT_STATES = Object.freeze([
    'STOPPED',
    'STARTING',
    'SCANNING',
    'ANALYZING',
    'WAITING_SIGNAL',
    'VALIDATING_RISK',
    'EXECUTING',
    'MANAGING_POSITION',
    'RUNNING',
    'PAUSED',
    'RISK_LOCKED',
    'RECONNECTING',
    'RECOVERING',
    'ERROR',
    'EMERGENCY_STOPPED',
  ]);

  const MARKET_REGIMES = Object.freeze([
    'BULL_TREND',
    'BEAR_TREND',
    'SIDEWAYS',
    'BREAKOUT',
    'COMPRESSION',
    'HIGH_VOLATILITY',
    'LOW_LIQUIDITY',
    'UNCERTAIN',
  ]);

  const AGENT_DEFS = Object.freeze([
    { id: 'market_scout', index: 1, nameVi: 'Trinh sát thị trường', nameEn: 'Market Scout', role: 'data_quality' },
    { id: 'market_analyst', index: 2, nameVi: 'Phân tích kỹ thuật', nameEn: 'Market Analyst', role: 'indicators' },
    { id: 'regime_detector', index: 3, nameVi: 'Nhận diện chế độ', nameEn: 'Regime Detector', role: 'regime' },
    { id: 'strategy_researcher', index: 4, nameVi: 'Nghiên cứu chiến lược', nameEn: 'Strategy Researcher', role: 'research' },
    { id: 'strategy_validator', index: 5, nameVi: 'Kiểm định chiến lược', nameEn: 'Strategy Validator', role: 'validation' },
    { id: 'strategy_router', index: 6, nameVi: 'Điều phối chiến lược', nameEn: 'Strategy Router', role: 'routing' },
    { id: 'capital_guardian', index: 7, nameVi: 'Bảo vệ vốn độc lập', nameEn: 'Capital Guardian', role: 'risk_veto' },
    { id: 'execution_trader', index: 8, nameVi: 'Thực thi lệnh', nameEn: 'Execution Trader', role: 'execution' },
    { id: 'position_manager', index: 9, nameVi: 'Quản lý vị thế', nameEn: 'Position Manager', role: 'position' },
    { id: 'portfolio_optimizer', index: 10, nameVi: 'Tối ưu danh mục', nameEn: 'Portfolio Optimizer', role: 'portfolio' },
    { id: 'performance_coach', index: 11, nameVi: 'Huấn luyện hiệu suất', nameEn: 'Performance Coach', role: 'telemetry' },
    { id: 'system_supervisor', index: 12, nameVi: 'Giám sát hệ thống', nameEn: 'System Supervisor', role: 'supervisor' },
  ]);

  // 24-strategy quantitative registry (6 core V6+ compatible + 18 V8.0 research-tagged strategies).
  // Strictly NO Martingale. Non-champion strategies default to RESEARCH_ONLY until passing OOS validation.
  const STRATEGY_REGISTRY = Object.freeze([
    { id: 'trend-pullback', version: '2.0', category: 'trend', nameVi: 'Hồi quy theo xu hướng EMA', nameEn: 'Trend Pullback EMA', regimes: ['BULL_TREND', 'BEAR_TREND'], status: 'CHAMPION', entry: 'EMA21 > EMA55 (hoặc ngược lại), hồi về EMA21 + RSI trung tính', exit: 'TP 1.8R / Trailing ATR / SL sau đáy hồi', riskModel: 'FIXED_FRACTION_ATR', requiredData: ['ohlcv', 'ema', 'rsi', 'atr'], invalidConditions: ['SIDEWAYS', 'LOW_LIQUIDITY', 'HIGH_VOLATILITY'], martingale: false },
    { id: 'breakout-momentum', version: '2.0', category: 'breakout', nameVi: 'Phá vỡ động lượng Donchian', nameEn: 'Breakout Momentum', regimes: ['BREAKOUT', 'COMPRESSION'], status: 'CHALLENGER', entry: 'Đóng nến vượt Donchian 20 kèm RVOL >= 1.3', exit: 'TP 2.2R hoặc quay lại trong kênh', riskModel: 'VOLATILITY_ADJUSTED', requiredData: ['ohlcv', 'donchian', 'volume', 'atr'], invalidConditions: ['LOW_LIQUIDITY', 'UNCERTAIN'], martingale: false },
    { id: 'range-mean-reversion', version: '2.0', category: 'mean_reversion', nameVi: 'Đảo chiều vùng biên BB/RSI', nameEn: 'Range Mean Reversion', regimes: ['SIDEWAYS'], status: 'CHALLENGER', entry: 'Chạm biên Bollinger 2σ + RSI quá mua/bán trong vùng đi ngang', exit: 'TP tại trục giữa SMA20 / SL ngoài 2.6σ', riskModel: 'FIXED_FRACTION_TIGHT', requiredData: ['ohlcv', 'bollinger', 'rsi', 'adx'], invalidConditions: ['BULL_TREND', 'BEAR_TREND', 'BREAKOUT'], martingale: false },
    { id: 'volatility-squeeze', version: '2.0', category: 'volatility', nameVi: 'Nén biến động BB/KC Squeeze', nameEn: 'Volatility Squeeze', regimes: ['COMPRESSION', 'BREAKOUT'], status: 'CHALLENGER', entry: 'Bollinger lọt vào Keltner rồi bung kèm động lượng', exit: 'Trailing ATR 1.8x sau khi đạt 1R', riskModel: 'VOLATILITY_ADJUSTED', requiredData: ['ohlcv', 'bollinger', 'keltner', 'atr'], invalidConditions: ['LOW_LIQUIDITY', 'UNCERTAIN'], martingale: false },
    { id: 'smc-liquidity-sweep', version: '2.0', category: 'structure', nameVi: 'Quét thanh khoản SMC', nameEn: 'Liquidity Sweep SMC', regimes: ['SIDEWAYS', 'BULL_TREND', 'BEAR_TREND'], status: 'RESEARCH_ONLY', entry: 'Râu nến quét đỉnh/đáy gần nhất rồi đóng cửa rút chân mạnh', exit: 'TP vùng đối diện / SL ngoài râu quét', riskModel: 'FIXED_FRACTION_TIGHT', requiredData: ['ohlcv', 'swings', 'volume'], invalidConditions: ['HIGH_VOLATILITY', 'LOW_LIQUIDITY'], martingale: false },
    { id: 'dual-mtf-ema', version: '2.0', category: 'mtf', nameVi: 'Đa khung EMA đồng thuận', nameEn: 'Multi-TF EMA Alignment', regimes: ['BULL_TREND', 'BEAR_TREND'], status: 'CHALLENGER', entry: 'Xu hướng khung lớn + điểm vào khung nhỏ đồng pha', exit: 'TP 2R hoặc mất cấu trúc EMA21', riskModel: 'FIXED_FRACTION_ATR', requiredData: ['ohlcv', 'htf_ohlcv', 'ema', 'rsi'], invalidConditions: ['SIDEWAYS', 'UNCERTAIN'], martingale: false },
    { id: 'ema-ribbon-rider', version: '1.0', category: 'trend', nameVi: 'Bám dải EMA 9/21/55', nameEn: 'EMA Ribbon Rider', regimes: ['BULL_TREND', 'BEAR_TREND'], status: 'RESEARCH_ONLY', entry: 'Dải EMA9 > EMA21 > EMA55 mở rộng đều và giá giữ trên EMA21', exit: 'Đóng khi EMA9 cắt ngược EMA21', riskModel: 'FIXED_FRACTION_ATR', requiredData: ['ohlcv', 'ema', 'atr'], invalidConditions: ['SIDEWAYS', 'COMPRESSION'], martingale: false },
    { id: 'supertrend-pullback', version: '1.0', category: 'trend', nameVi: 'Hồi quy theo SuperTrend', nameEn: 'SuperTrend Pullback', regimes: ['BULL_TREND', 'BEAR_TREND'], status: 'RESEARCH_ONLY', entry: 'Xu hướng tăng/giảm rõ, nến kiểm lại đường hỗ trợ động ATR', exit: 'Trailing theo ATR(10,3)', riskModel: 'VOLATILITY_ADJUSTED', requiredData: ['ohlcv', 'atr', 'ema'], invalidConditions: ['SIDEWAYS', 'UNCERTAIN'], martingale: false },
    { id: 'ichimoku-kumo-break', version: '1.0', category: 'trend', nameVi: 'Phá mây Ichimoku', nameEn: 'Ichimoku Cloud Break', regimes: ['BREAKOUT', 'BULL_TREND', 'BEAR_TREND'], status: 'RESEARCH_ONLY', entry: 'Giá đóng cửa thoát khỏi mây Kumo, Tenkan vượt Kijun', exit: 'SL dưới Kijun / TP 2R', riskModel: 'FIXED_FRACTION_ATR', requiredData: ['ohlcv', 'ichimoku'], invalidConditions: ['SIDEWAYS', 'LOW_LIQUIDITY'], martingale: false },
    { id: 'adx-trend-filter', version: '1.0', category: 'trend', nameVi: 'Lọc xu hướng mạnh ADX', nameEn: 'ADX Trend Continuation', regimes: ['BULL_TREND', 'BEAR_TREND'], status: 'RESEARCH_ONLY', entry: 'ADX proxy >= 24, nến hồi nhỏ ngược xu hướng kèm vol giảm', exit: 'TP 1.8R hoặc ADX suy yếu', riskModel: 'FIXED_FRACTION_ATR', requiredData: ['ohlcv', 'adx', 'ema', 'volume'], invalidConditions: ['SIDEWAYS', 'COMPRESSION'], martingale: false },
    { id: 'donchian-turtle-v8', version: '1.0', category: 'breakout', nameVi: 'Kênh Donchian 20/10', nameEn: 'Donchian 20/10 Breakout', regimes: ['BREAKOUT', 'BULL_TREND', 'BEAR_TREND'], status: 'RESEARCH_ONLY', entry: 'Phá đỉnh/đáy 20 nến khi độ rộng kênh mở rộng', exit: 'Thoát khi thủng kênh 10 nến ngược lại', riskModel: 'VOLATILITY_ADJUSTED', requiredData: ['ohlcv', 'donchian', 'atr'], invalidConditions: ['SIDEWAYS', 'LOW_LIQUIDITY'], martingale: false },
    { id: 'keltner-breakout', version: '1.0', category: 'breakout', nameVi: 'Phá vỡ kênh Keltner', nameEn: 'Keltner Channel Breakout', regimes: ['BREAKOUT', 'COMPRESSION'], status: 'RESEARCH_ONLY', entry: 'Đóng nến ngoài Keltner 2.0 ATR kèm RVOL > 1.25', exit: 'TP 2.0R hoặc về EMA20', riskModel: 'VOLATILITY_ADJUSTED', requiredData: ['ohlcv', 'keltner', 'volume'], invalidConditions: ['LOW_LIQUIDITY', 'UNCERTAIN'], martingale: false },
    { id: 'orb-session-break', version: '1.0', category: 'breakout', nameVi: 'Phá vỡ biên đầu phiên', nameEn: 'Opening Range Breakout', regimes: ['BREAKOUT'], status: 'RESEARCH_ONLY', entry: 'Vượt biên tích lũy 8 nến đầu kèm volume xác nhận', exit: 'TP 1.5x độ rộng biên / SL giữa biên', riskModel: 'FIXED_FRACTION_TIGHT', requiredData: ['ohlcv', 'volume'], invalidConditions: ['LOW_LIQUIDITY', 'HIGH_VOLATILITY'], martingale: false },
    { id: 'vwap-reversion', version: '1.0', category: 'mean_reversion', nameVi: 'Hồi quy về VWAP', nameEn: 'VWAP Mean Reversion', regimes: ['SIDEWAYS'], status: 'RESEARCH_ONLY', entry: 'Giá lệch >= 1.8 ATR khỏi VWAP trong thị trường đi ngang', exit: 'TP tại VWAP / SL ngoài 2.8 ATR', riskModel: 'FIXED_FRACTION_TIGHT', requiredData: ['ohlcv', 'vwap', 'atr', 'volume'], invalidConditions: ['BULL_TREND', 'BEAR_TREND', 'BREAKOUT'], martingale: false },
    { id: 'stoch-rsi-reversal', version: '1.0', category: 'mean_reversion', nameVi: 'Đảo chiều StochRSI', nameEn: 'StochRSI Extremes', regimes: ['SIDEWAYS'], status: 'RESEARCH_ONLY', entry: 'StochRSI cắt lên từ <20 hoặc cắt xuống từ >80 tại hỗ trợ/kháng cự', exit: 'TP vùng giữa kênh / SL cố định ATR', riskModel: 'FIXED_FRACTION_TIGHT', requiredData: ['ohlcv', 'stoch_rsi', 'bollinger'], invalidConditions: ['BULL_TREND', 'BEAR_TREND'], martingale: false },
    { id: 'zscore-band-revert', version: '1.0', category: 'mean_reversion', nameVi: 'Z-Score lệch chuẩn', nameEn: 'Z-Score Reversion', regimes: ['SIDEWAYS'], status: 'RESEARCH_ONLY', entry: '|Z-Score| >= 2.2 và nến đảo chiều xác nhận', exit: 'TP Z-Score về 0 / SL |Z| >= 3.2', riskModel: 'FIXED_FRACTION_TIGHT', requiredData: ['ohlcv', 'bollinger'], invalidConditions: ['BREAKOUT', 'HIGH_VOLATILITY'], martingale: false },
    { id: 'anchored-vwap-bounce', version: '1.0', category: 'structure', nameVi: 'Bật từ Anchored VWAP', nameEn: 'Anchored VWAP Bounce', regimes: ['BULL_TREND', 'BEAR_TREND'], status: 'RESEARCH_ONLY', entry: 'Giá kiểm lại Anchored VWAP từ đỉnh/đáy xoay chiều lớn', exit: 'TP đỉnh/đáy gần nhất / SL dưới AVWAP', riskModel: 'FIXED_FRACTION_ATR', requiredData: ['ohlcv', 'avwap', 'volume'], invalidConditions: ['LOW_LIQUIDITY', 'UNCERTAIN'], martingale: false },
    { id: 'obv-divergence', version: '1.0', category: 'momentum', nameVi: 'Phân kỳ OBV động lượng', nameEn: 'OBV Divergence', regimes: ['SIDEWAYS', 'COMPRESSION', 'BULL_TREND', 'BEAR_TREND'], status: 'RESEARCH_ONLY', entry: 'Giá tạo đáy/đỉnh mới nhưng OBV không xác nhận', exit: 'TP 1.8R / SL ngoài cực trị phân kỳ', riskModel: 'FIXED_FRACTION_TIGHT', requiredData: ['ohlcv', 'obv', 'rsi'], invalidConditions: ['LOW_LIQUIDITY', 'HIGH_VOLATILITY'], martingale: false },
    { id: 'rvol-momentum-burst', version: '1.0', category: 'momentum', nameVi: 'Bùng nổ khối lượng RVOL', nameEn: 'RVOL Momentum Burst', regimes: ['BREAKOUT', 'BULL_TREND', 'BEAR_TREND'], status: 'RESEARCH_ONLY', entry: 'RVOL >= 1.8 với thân nến >= 60% biên độ', exit: 'Trailing nhanh 1.2 ATR', riskModel: 'VOLATILITY_ADJUSTED', requiredData: ['ohlcv', 'volume', 'atr'], invalidConditions: ['LOW_LIQUIDITY', 'SIDEWAYS'], martingale: false },
    { id: 'rsi-trend-continuation', version: '1.0', category: 'momentum', nameVi: 'Tiếp diễn RSI 40–60', nameEn: 'RSI Trend Continuation', regimes: ['BULL_TREND', 'BEAR_TREND'], status: 'RESEARCH_ONLY', entry: 'Trong xu hướng, RSI hồi về 42–52 (LONG) hoặc 48–58 (SHORT) rồi bật lại', exit: 'TP 1.6R / SL theo cấu trúc', riskModel: 'FIXED_FRACTION_ATR', requiredData: ['ohlcv', 'rsi', 'ema'], invalidConditions: ['SIDEWAYS', 'UNCERTAIN'], martingale: false },
    { id: 'volume-profile-poc', version: '1.0', category: 'structure', nameVi: 'Hồi về POC Volume Profile', nameEn: 'Volume Profile Value Revert', regimes: ['SIDEWAYS', 'COMPRESSION'], status: 'RESEARCH_ONLY', entry: 'Giá thoát khỏi VAL/VAH rồi quay lại vùng giá trị', exit: 'TP tại POC / SL ngoài vùng biên', riskModel: 'FIXED_FRACTION_TIGHT', requiredData: ['ohlcv', 'volume_profile'], invalidConditions: ['BREAKOUT', 'HIGH_VOLATILITY'], martingale: false },
    { id: 'fib-retracement-trend', version: '1.0', category: 'structure', nameVi: 'Hồi Fibonacci 0.5–0.618', nameEn: 'Fibonacci 0.5–0.618 Pullback', regimes: ['BULL_TREND', 'BEAR_TREND'], status: 'RESEARCH_ONLY', entry: 'Nhịp hồi chạm vùng 0.5–0.618 của sóng đẩy gần nhất kèm nến xác nhận', exit: 'TP đỉnh/đáy sóng 0 / SL dưới 0.786', riskModel: 'FIXED_FRACTION_ATR', requiredData: ['ohlcv', 'swings', 'ema'], invalidConditions: ['SIDEWAYS', 'HIGH_VOLATILITY'], martingale: false },
    { id: 'atr-expansion-guard', version: '1.0', category: 'volatility', nameVi: 'Mở rộng ATR có kiểm soát', nameEn: 'Controlled ATR Expansion', regimes: ['BREAKOUT'], status: 'RESEARCH_ONLY', entry: 'ATR bật từ vùng nén <0.7x lên >1.1x trung bình cùng hướng EMA', exit: 'TP 2.0R / SL 1.0 ATR', riskModel: 'VOLATILITY_ADJUSTED', requiredData: ['ohlcv', 'atr', 'ema'], invalidConditions: ['HIGH_VOLATILITY', 'LOW_LIQUIDITY'], martingale: false },
    { id: 'defensive-cash-filter', version: '1.0', category: 'defensive', nameVi: 'Bộ lọc đứng ngoài phòng thủ', nameEn: 'Defensive Cash Preservation', regimes: ['LOW_LIQUIDITY', 'UNCERTAIN', 'HIGH_VOLATILITY'], status: 'CHAMPION', entry: 'Không mở lệnh mới khi điều kiện rủi ro, thanh khoản hoặc dữ liệu kém', exit: 'Chờ thị trường quay về chế độ rõ ràng', riskModel: 'NO_NEW_EXPOSURE', requiredData: ['ohlcv', 'atr', 'spread'], invalidConditions: [], martingale: false },
  ]);

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  function mean(arr) {
    if (!arr || !arr.length) return null;
    let s = 0;
    for (let i = 0; i < arr.length; i++) s += arr[i];
    return s / arr.length;
  }

  function stdev(arr) {
    if (!arr || arr.length < 2) return 0;
    const m = mean(arr);
    let s = 0;
    for (let i = 0; i < arr.length; i++) {
      const d = arr[i] - m;
      s += d * d;
    }
    return Math.sqrt(s / arr.length);
  }

  function calcSMA(values, period) {
    if (!Array.isArray(values) || values.length < period || period <= 0) return null;
    return mean(values.slice(values.length - period));
  }

  function calcEMASeries(values, period) {
    if (!Array.isArray(values) || values.length < period || period <= 0) return [];
    const k = 2 / (period + 1);
    const out = new Array(values.length).fill(null);
    let e = mean(values.slice(0, period));
    out[period - 1] = e;
    for (let i = period; i < values.length; i++) {
      e = values[i] * k + e * (1 - k);
      out[i] = e;
    }
    return out;
  }

  function calcRSI(closes, period = 14) {
    if (!Array.isArray(closes) || closes.length <= period) return null;
    let gain = 0;
    let loss = 0;
    for (let i = closes.length - period; i < closes.length; i++) {
      const diff = closes[i] - closes[i - 1];
      if (diff >= 0) gain += diff;
      else loss -= diff;
    }
    if (loss === 0) return gain === 0 ? 50 : 100;
    const rs = gain / loss;
    return 100 - 100 / (1 + rs);
  }

  function calcATR(bars, period = 14) {
    if (!Array.isArray(bars) || bars.length <= period) return null;
    let sum = 0;
    for (let i = bars.length - period; i < bars.length; i++) {
      const b = bars[i];
      const prev = bars[i - 1];
      const tr = Math.max(b.h - b.l, Math.abs(b.h - prev.c), Math.abs(b.l - prev.c));
      sum += tr;
    }
    return sum / period;
  }

  function calcBollinger(closes, period = 20, mult = 2) {
    if (!Array.isArray(closes) || closes.length < period) return null;
    const slice = closes.slice(closes.length - period);
    const mid = mean(slice);
    const sd = stdev(slice);
    const upper = mid + mult * sd;
    const lower = mid - mult * sd;
    const widthPct = mid > 0 ? ((upper - lower) / mid) * 100 : 0;
    const zScore = sd > 1e-12 ? (closes[closes.length - 1] - mid) / sd : 0;
    return { mid, upper, lower, sd, widthPct, zScore };
  }

  function calcStochRSI(closes, period = 14) {
    if (!Array.isArray(closes) || closes.length < period * 2) return null;
    const rsis = [];
    for (let i = closes.length - period; i <= closes.length; i++) {
      const r = calcRSI(closes.slice(0, i), period);
      if (r != null) rsis.push(r);
    }
    if (rsis.length < 3) return null;
    const minR = Math.min(...rsis);
    const maxR = Math.max(...rsis);
    const cur = rsis[rsis.length - 1];
    if (maxR - minR < 1e-9) return 50;
    return clamp(((cur - minR) / (maxR - minR)) * 100, 0, 100);
  }

  function calcDonchian(bars, period = 20) {
    if (!Array.isArray(bars) || bars.length < period) return null;
    const slice = bars.slice(bars.length - period);
    const high = Math.max(...slice.map((b) => b.h));
    const low = Math.min(...slice.map((b) => b.l));
    return { high, low, mid: (high + low) / 2, widthPct: low > 0 ? ((high - low) / low) * 100 : 0 };
  }

  function calcKeltner(bars, closes, period = 20, mult = 1.5) {
    if (!Array.isArray(bars) || bars.length < period + 1) return null;
    const emaSeries = calcEMASeries(closes, period);
    const mid = emaSeries[emaSeries.length - 1];
    const atr = calcATR(bars, period);
    if (mid == null || atr == null) return null;
    return { mid, upper: mid + mult * atr, lower: mid - mult * atr, atr };
  }

  function calcOBV(bars) {
    if (!Array.isArray(bars) || bars.length < 2) return null;
    let obv = 0;
    let hasVol = false;
    for (let i = 1; i < bars.length; i++) {
      const v = Number(bars[i].v);
      if (!Number.isFinite(v)) continue;
      hasVol = true;
      if (bars[i].c > bars[i - 1].c) obv += v;
      else if (bars[i].c < bars[i - 1].c) obv -= v;
    }
    return hasVol ? obv : null;
  }

  function calcVWAP(bars, lookback = 48) {
    if (!Array.isArray(bars) || bars.length < 5) return null;
    const slice = bars.slice(Math.max(0, bars.length - lookback));
    let pv = 0;
    let vol = 0;
    for (const b of slice) {
      const v = Number(b.v);
      if (!Number.isFinite(v) || v <= 0) continue;
      pv += ((b.h + b.l + b.c) / 3) * v;
      vol += v;
    }
    return vol > 0 ? pv / vol : null;
  }

  function calcIchimoku(bars) {
    if (!Array.isArray(bars) || bars.length < 52) return null;
    const midHL = (len) => {
      const s = bars.slice(bars.length - len);
      return (Math.max(...s.map((b) => b.h)) + Math.min(...s.map((b) => b.l))) / 2;
    };
    const tenkan = midHL(9);
    const kijun = midHL(26);
    const spanA = (tenkan + kijun) / 2;
    const spanB = midHL(52);
    return { tenkan, kijun, spanA, spanB, cloudTop: Math.max(spanA, spanB), cloudBottom: Math.min(spanA, spanB) };
  }

  function calcVolumeProfile(bars, bins = 12) {
    if (!Array.isArray(bars) || bars.length < 15) return null;
    const hi = Math.max(...bars.map((b) => b.h));
    const lo = Math.min(...bars.map((b) => b.l));
    if (hi <= lo) return null;
    const step = (hi - lo) / bins;
    const hist = new Array(bins).fill(0);
    let totalVol = 0;
    for (const b of bars) {
      const v = Number(b.v);
      if (!Number.isFinite(v) || v <= 0) continue;
      const tp = (b.h + b.l + b.c) / 3;
      const idx = clamp(Math.floor((tp - lo) / step), 0, bins - 1);
      hist[idx] += v;
      totalVol += v;
    }
    if (totalVol <= 0) return null;
    let pocIdx = 0;
    for (let i = 1; i < bins; i++) {
      if (hist[i] > hist[pocIdx]) pocIdx = i;
    }
    let valIdx = pocIdx;
    let vahIdx = pocIdx;
    let acc = hist[pocIdx];
    const target = totalVol * 0.7;
    while (acc < target && (valIdx > 0 || vahIdx < bins - 1)) {
      const leftVol = valIdx > 0 ? hist[valIdx - 1] : -1;
      const rightVol = vahIdx < bins - 1 ? hist[vahIdx + 1] : -1;
      if (rightVol >= leftVol) {
        vahIdx++;
        acc += hist[vahIdx];
      } else {
        valIdx--;
        acc += hist[valIdx];
      }
    }
    return {
      poc: lo + (pocIdx + 0.5) * step,
      val: lo + valIdx * step,
      vah: lo + (vahIdx + 1) * step,
    };
  }

  function computeV8Indicators(rawBars) {
    const bars = Array.isArray(rawBars)
      ? rawBars.filter((b) => b && [b.o, b.h, b.l, b.c].every((n) => Number.isFinite(Number(n)))).map((b) => ({
          t: Number(b.t || 0),
          o: Number(b.o),
          h: Number(b.h),
          l: Number(b.l),
          c: Number(b.c),
          v: b.v != null && Number.isFinite(Number(b.v)) ? Number(b.v) : null,
        }))
      : [];

    if (bars.length < 25) {
      return { ready: false, count: bars.length, reason: 'INSUFFICIENT_BARS' };
    }

    const closes = bars.map((b) => b.c);
    const last = bars[bars.length - 1];
    const price = last.c;
    const ema9 = calcEMASeries(closes, 9).at(-1) ?? null;
    const ema21 = calcEMASeries(closes, 21).at(-1) ?? null;
    const ema55 = calcEMASeries(closes, 55).at(-1) ?? null;
    const sma20 = calcSMA(closes, 20);
    const rsi = calcRSI(closes, 14);
    const stochRsi = calcStochRSI(closes, 14);
    const atr = calcATR(bars, 14);
    const atrPct = atr != null && price > 0 ? (atr / price) * 100 : null;
    const bollinger = calcBollinger(closes, 20, 2);
    const donchian = calcDonchian(bars, 20);
    const prevDonchian = bars.length > 20 ? calcDonchian(bars.slice(0, bars.length - 1), 20) : donchian;
    const keltner = calcKeltner(bars, closes, 20, 1.5);
    const obv = calcOBV(bars);
    const vwap = calcVWAP(bars, 48);
    const anchoredVwap = calcVWAP(bars, Math.min(bars.length, 96));
    const ichimoku = calcIchimoku(bars);
    const volumeProfile = calcVolumeProfile(bars.slice(-60));

    // Relative volume (RVOL) against previous 20 bars
    let rvol = null;
    const vols = bars.slice(-21, -1).map((b) => b.v).filter((v) => v != null && v > 0);
    if (last.v != null && vols.length >= 10) {
      const avgV = mean(vols);
      if (avgV > 0) rvol = last.v / avgV;
    }

    // Realized historical volatility % (log returns stdev over 20 bars)
    const rets = [];
    for (let i = Math.max(1, closes.length - 20); i < closes.length; i++) {
      if (closes[i - 1] > 0 && closes[i] > 0) rets.push(Math.log(closes[i] / closes[i - 1]));
    }
    const volatilityPct = rets.length >= 10 ? stdev(rets) * 100 : null;

    // Trend strength proxy (0-100) from EMA separation vs ATR
    let trendStrength = 0;
    if (ema21 != null && ema55 != null && atr != null && atr > 0) {
      trendStrength = clamp((Math.abs(ema21 - ema55) / atr) * 28, 0, 100);
    }

    const squeeze = Boolean(bollinger && keltner && bollinger.upper <= keltner.upper && bollinger.lower >= keltner.lower);
    const slopePct = ema21 != null && ema55 != null && ema55 > 0 ? ((ema21 - ema55) / ema55) * 100 : 0;

    return {
      ready: true,
      count: bars.length,
      price,
      lastBar: last,
      ema9,
      ema21,
      ema55,
      sma20,
      rsi,
      stochRsi,
      atr,
      atrPct,
      bollinger,
      donchian,
      prevDonchian,
      keltner,
      obv,
      vwap,
      anchoredVwap,
      ichimoku,
      volumeProfile,
      rvol,
      volatilityPct,
      trendStrength,
      squeeze,
      slopePct,
    };
  }

  function detectMarketRegime(rawBarsOrIndicators, opts = {}) {
    const ind = rawBarsOrIndicators && rawBarsOrIndicators.ready !== undefined
      ? rawBarsOrIndicators
      : computeV8Indicators(rawBarsOrIndicators);

    if (!ind || !ind.ready) {
      return {
        regime: 'UNCERTAIN',
        confidence: 0,
        features: {},
        explainVi: 'Chưa đủ dữ liệu nến đóng để nhận diện chế độ thị trường.',
        explainEn: 'Insufficient closed candle data to classify market regime.',
      };
    }

    const spreadBps = Number(opts.spreadBps || 0);
    const atrPct = Number(ind.atrPct || 0);
    const rvol = ind.rvol;
    const trendStrength = Number(ind.trendStrength || 0);
    const slopePct = Number(ind.slopePct || 0);
    const squeeze = Boolean(ind.squeeze);
    const breakoutUp = ind.prevDonchian && ind.price > ind.prevDonchian.high;
    const breakoutDown = ind.prevDonchian && ind.price < ind.prevDonchian.low;

    let regime = 'UNCERTAIN';
    let confidence = 45;
    let explainVi = 'Tín hiệu cấu trúc chưa đồng thuận.';
    let explainEn = 'Market structure signals are mixed.';

    if (spreadBps >= 35 || (rvol != null && rvol < 0.35)) {
      regime = 'LOW_LIQUIDITY';
      confidence = 82;
      explainVi = 'Thanh khoản thấp hoặc spread giãn rộng — ưu tiên đứng ngoài.';
      explainEn = 'Low liquidity or wide spread detected — defensive stand-aside.';
    } else if (atrPct >= 2.8 || (ind.volatilityPct != null && ind.volatilityPct >= 2.0)) {
      regime = 'HIGH_VOLATILITY';
      confidence = 80;
      explainVi = `Biến động cao bất thường (ATR ${atrPct.toFixed(2)}%). Giảm đòn bẩy hoặc chờ ổn định.`;
      explainEn = `Elevated volatility (ATR ${atrPct.toFixed(2)}%). Reduce leverage or wait.`;
    } else if ((breakoutUp || breakoutDown) && (rvol == null || rvol >= 1.15)) {
      regime = 'BREAKOUT';
      confidence = clamp(Math.round(62 + (rvol ? Math.min(25, (rvol - 1) * 20) : 8)), 55, 92);
      explainVi = breakoutUp
        ? 'Giá vừa phá đỉnh Donchian 20 kèm động lượng.'
        : 'Giá vừa phá đáy Donchian 20 kèm áp lực bán.';
      explainEn = breakoutUp
        ? 'Price broke above the 20-bar Donchian high with momentum.'
        : 'Price broke below the 20-bar Donchian low with pressure.';
    } else if (squeeze) {
      regime = 'COMPRESSION';
      confidence = 74;
      explainVi = 'Bollinger nằm trong Keltner — giai đoạn nén biến động trước bùng nổ.';
      explainEn = 'Bollinger Bands inside Keltner — volatility compression phase.';
    } else if (ind.ema21 != null && ind.ema55 != null && trendStrength >= 26 && slopePct > 0.12 && ind.price >= ind.ema55) {
      regime = 'BULL_TREND';
      confidence = clamp(Math.round(55 + trendStrength * 0.42), 55, 93);
      explainVi = `Xu hướng tăng rõ rệt (EMA21 > EMA55, độ mạnh ${Math.round(trendStrength)}/100).`;
      explainEn = `Clear bullish trend (EMA21 > EMA55, strength ${Math.round(trendStrength)}/100).`;
    } else if (ind.ema21 != null && ind.ema55 != null && trendStrength >= 26 && slopePct < -0.12 && ind.price <= ind.ema55) {
      regime = 'BEAR_TREND';
      confidence = clamp(Math.round(55 + trendStrength * 0.42), 55, 93);
      explainVi = `Xu hướng giảm rõ rệt (EMA21 < EMA55, độ mạnh ${Math.round(trendStrength)}/100).`;
      explainEn = `Clear bearish trend (EMA21 < EMA55, strength ${Math.round(trendStrength)}/100).`;
    } else if (trendStrength < 24 && atrPct > 0 && atrPct < 2.2) {
      regime = 'SIDEWAYS';
      confidence = clamp(Math.round(78 - trendStrength * 0.6), 55, 85);
      explainVi = 'Thị trường đi ngang trong biên — ưu tiên chọn lọc vùng biên hoặc đứng ngoài.';
      explainEn = 'Range-bound market — prefer selective mean-reversion or stand aside.';
    }

    return {
      regime,
      confidence,
      features: {
        atrPct: Number(atrPct.toFixed(3)),
        trendStrength: Math.round(trendStrength),
        slopePct: Number(slopePct.toFixed(3)),
        rvol: rvol != null ? Number(rvol.toFixed(2)) : null,
        squeeze,
        spreadBps,
      },
      explainVi,
      explainEn,
    };
  }

  function buildSmartSignal(bars, opts = {}) {
    const symbol = String(opts.symbol || 'ZECUSDT').toUpperCase();
    const timeframe = String(opts.timeframe || '15m');
    const feeRate = Number.isFinite(Number(opts.feeRate)) ? Number(opts.feeRate) : 0.0006;
    const slippageBps = Number.isFinite(Number(opts.slippageBps)) ? Number(opts.slippageBps) : 3;
    const spreadBps = Number.isFinite(Number(opts.spreadBps)) ? Number(opts.spreadBps) : 2;
    const now = Number(opts.now || Date.now());
    const minScore = Number.isFinite(Number(opts.minScore)) ? Number(opts.minScore) : 58;

    const ind = computeV8Indicators(bars);
    const regimeInfo = detectMarketRegime(ind, { spreadBps });
    const roundTripCostPct = feeRate * 200 + (slippageBps + spreadBps) / 100;

    if (!ind.ready || !ind.atr || ind.price <= 0) {
      return {
        symbol,
        timeframe,
        direction: 'NO_TRADE',
        strategyId: 'defensive-cash-filter',
        regime: regimeInfo.regime,
        signalScore: 0,
        isCalibratedProbability: false,
        scoreNote: 'Internal heuristic score (0–100), NOT calibrated win probability.',
        price: ind.price || null,
        entry: null,
        stopLoss: null,
        takeProfit: null,
        invalidation: null,
        expectedRR: 0,
        estCostPct: Number(roundTripCostPct.toFixed(4)),
        expiresAt: now + 60_000,
        explainVi: 'Chưa đủ dữ liệu nến để tính tín hiệu.',
        explainEn: 'Insufficient candle history to compute a signal.',
      };
    }

    let side = 0;
    let strategyId = 'defensive-cash-filter';
    let score = 20;
    let slMult = 1.4;
    let tpMult = 2.4;
    let reasonVi = 'Không có thiết lập đạt chất lượng sau khi trừ chi phí.';
    let reasonEn = 'No setup met quality threshold after estimated costs.';

    const r = regimeInfo.regime;
    if (r === 'LOW_LIQUIDITY' || r === 'HIGH_VOLATILITY' || r === 'UNCERTAIN') {
      strategyId = 'defensive-cash-filter';
      score = 18;
      reasonVi = regimeInfo.explainVi;
      reasonEn = regimeInfo.explainEn;
    } else if (r === 'BULL_TREND' && ind.rsi != null && ind.rsi >= 42 && ind.rsi <= 68) {
      side = 1;
      strategyId = 'trend-pullback';
      score = clamp(Math.round(52 + regimeInfo.confidence * 0.35 + (ind.rvol ? Math.min(10, (ind.rvol - 0.8) * 8) : 0)), 40, 94);
      reasonVi = `Xu hướng tăng + RSI ${ind.rsi.toFixed(1)} trong vùng hồi khỏe.`;
      reasonEn = `Bullish trend with healthy RSI (${ind.rsi.toFixed(1)}) pullback zone.`;
    } else if (r === 'BEAR_TREND' && ind.rsi != null && ind.rsi <= 58 && ind.rsi >= 32) {
      side = -1;
      strategyId = 'trend-pullback';
      score = clamp(Math.round(52 + regimeInfo.confidence * 0.35 + (ind.rvol ? Math.min(10, (ind.rvol - 0.8) * 8) : 0)), 40, 94);
      reasonVi = `Xu hướng giảm + RSI ${ind.rsi.toFixed(1)} phù hợp bán thuận xu hướng.`;
      reasonEn = `Bearish trend with RSI (${ind.rsi.toFixed(1)}) aligned for continuation.`;
    } else if (r === 'BREAKOUT' && ind.prevDonchian) {
      side = ind.price > ind.prevDonchian.high ? 1 : ind.price < ind.prevDonchian.low ? -1 : 0;
      strategyId = 'breakout-momentum';
      slMult = 1.3;
      tpMult = 2.6;
      score = side !== 0 ? clamp(Math.round(50 + regimeInfo.confidence * 0.38), 45, 92) : 25;
      reasonVi = regimeInfo.explainVi;
      reasonEn = regimeInfo.explainEn;
    } else if (r === 'SIDEWAYS' && ind.bollinger && ind.rsi != null) {
      if (ind.bollinger.zScore <= -1.7 && ind.rsi <= 36) {
        side = 1;
        strategyId = 'range-mean-reversion';
        slMult = 1.2;
        tpMult = 1.9;
        score = clamp(Math.round(50 + Math.abs(ind.bollinger.zScore) * 10), 45, 84);
        reasonVi = `Giá chạm biên dưới Bollinger (Z=${ind.bollinger.zScore.toFixed(2)}) & RSI thấp.`;
        reasonEn = `Price near lower Bollinger band (Z=${ind.bollinger.zScore.toFixed(2)}) with low RSI.`;
      } else if (ind.bollinger.zScore >= 1.7 && ind.rsi >= 64) {
        side = -1;
        strategyId = 'range-mean-reversion';
        slMult = 1.2;
        tpMult = 1.9;
        score = clamp(Math.round(50 + Math.abs(ind.bollinger.zScore) * 10), 45, 84);
        reasonVi = `Giá chạm biên trên Bollinger (Z=${ind.bollinger.zScore.toFixed(2)}) & RSI cao.`;
        reasonEn = `Price near upper Bollinger band (Z=${ind.bollinger.zScore.toFixed(2)}) with high RSI.`;
      }
    } else if (r === 'COMPRESSION') {
      strategyId = 'volatility-squeeze';
      score = 42;
      reasonVi = 'Nén biến động — theo dõi chờ nến phá vỡ xác nhận.';
      reasonEn = 'Volatility squeeze — waiting for confirmed breakout candle.';
    }

    const atr = ind.atr;
    const stopLoss = side !== 0 ? ind.price - side * atr * slMult : null;
    const takeProfit = side !== 0 ? ind.price + side * atr * tpMult : null;
    const grossTargetPct = side !== 0 ? (Math.abs(takeProfit - ind.price) / ind.price) * 100 : 0;
    const grossRiskPct = side !== 0 ? (Math.abs(ind.price - stopLoss) / ind.price) * 100 : 0;
    const netRewardPct = Math.max(0, grossTargetPct - roundTripCostPct);
    const netRiskPct = grossRiskPct + roundTripCostPct;
    const expectedRR = side !== 0 && netRiskPct > 0 ? netRewardPct / netRiskPct : 0;

    // Penalize cost-drag setups and block low-score or poor net R:R
    if (side !== 0 && (grossTargetPct <= roundTripCostPct * 1.8 || expectedRR < 1.05)) {
      score = Math.min(score, 44);
      side = 0;
      strategyId = 'defensive-cash-filter';
      reasonVi = `Lợi thế kỳ vọng (${grossTargetPct.toFixed(2)}%) không đủ bù chi phí (${roundTripCostPct.toFixed(2)}%).`;
      reasonEn = `Expected move (${grossTargetPct.toFixed(2)}%) too small relative to costs (${roundTripCostPct.toFixed(2)}%).`;
    } else if (side !== 0 && score < minScore) {
      side = 0;
      strategyId = 'defensive-cash-filter';
    }

    const direction = side === 1 ? 'LONG' : side === -1 ? 'SHORT' : 'NO_TRADE';

    return {
      symbol,
      timeframe,
      direction,
      strategyId,
      regime: regimeInfo.regime,
      regimeConfidence: regimeInfo.confidence,
      signalScore: score,
      isCalibratedProbability: false,
      scoreNote: 'Internal heuristic score (0–100), NOT calibrated win probability.',
      price: ind.price,
      entry: side !== 0 ? ind.price : null,
      stopLoss: side !== 0 ? Number(stopLoss.toFixed(6)) : null,
      takeProfit: side !== 0 ? Number(takeProfit.toFixed(6)) : null,
      invalidation: side !== 0 ? Number(stopLoss.toFixed(6)) : null,
      expectedRR: Number(expectedRR.toFixed(2)),
      estCostPct: Number(roundTripCostPct.toFixed(4)),
      atrPct: ind.atrPct != null ? Number(ind.atrPct.toFixed(3)) : null,
      rvol: ind.rvol != null ? Number(ind.rvol.toFixed(2)) : null,
      rsi: ind.rsi != null ? Number(ind.rsi.toFixed(1)) : null,
      expiresAt: now + 5 * 60_000,
      explainVi: reasonVi,
      explainEn: reasonEn,
    };
  }

  function rankOpportunities(candidates = []) {
    return [...candidates]
      .filter((c) => c && typeof c === 'object')
      .map((c) => ({
        ...c,
        opportunityScore:
          c.direction === 'NO_TRADE'
            ? Math.round((c.signalScore || 0) * 0.4)
            : clamp(Math.round((c.signalScore || 0) * 0.7 + Math.min(30, (c.expectedRR || 0) * 14)), 0, 100),
      }))
      .sort((a, b) => b.opportunityScore - a.opportunityScore);
  }

  function routeAdaptiveStrategy(regime, registry = STRATEGY_REGISTRY) {
    const matches = registry.filter((s) => s.regimes.includes(regime) && !s.martingale);
    const preferred =
      matches.find((s) => s.status === 'CHAMPION') ||
      matches.find((s) => s.status === 'CHALLENGER') ||
      registry.find((s) => s.id === 'defensive-cash-filter');
    return {
      regime,
      selectedStrategy: preferred,
      candidates: matches.map((s) => s.id),
      allowTrade: preferred && preferred.id !== 'defensive-cash-filter' && preferred.status !== 'RESEARCH_ONLY',
    };
  }

  function computeValidationMetrics(trades = [], initialCapital = 100) {
    const clean = Array.isArray(trades)
      ? trades.map((t) => Number(typeof t === 'number' ? t : t?.pnl)).filter(Number.isFinite)
      : [];
    const n = clean.length;
    if (n === 0) {
      return {
        sampleSize: 0,
        netPnl: 0,
        winRatePct: 0,
        expectancy: 0,
        profitFactor: 0,
        sharpe: 0,
        sortino: 0,
        calmar: 0,
        maxDrawdownPct: 0,
        maxRecoveryTrades: 0,
        turnover: 0,
      };
    }

    let equity = initialCapital > 0 ? initialCapital : 100;
    let peak = equity;
    let peakIdx = 0;
    let maxDdPct = 0;
    let maxRecoveryTrades = 0;
    let grossProfit = 0;
    let grossLoss = 0;
    let wins = 0;
    const returns = [];

    for (let i = 0; i < n; i++) {
      const pnl = clean[i];
      const prevEq = equity;
      equity += pnl;
      if (prevEq > 0) returns.push(pnl / prevEq);
      if (pnl > 0) {
        wins++;
        grossProfit += pnl;
      } else if (pnl < 0) {
        grossLoss += Math.abs(pnl);
      }
      if (equity >= peak) {
        maxRecoveryTrades = Math.max(maxRecoveryTrades, i - peakIdx);
        peak = equity;
        peakIdx = i;
      } else if (peak > 0) {
        const dd = ((peak - equity) / peak) * 100;
        if (dd > maxDdPct) maxDdPct = dd;
      }
    }
    if (equity < peak) maxRecoveryTrades = Math.max(maxRecoveryTrades, n - peakIdx);

    const avgRet = mean(returns) || 0;
    const sdRet = stdev(returns);
    const downRets = returns.filter((r) => r < 0);
    const downSd = downRets.length > 1 ? stdev(downRets) : 0;
    const ann = Math.sqrt(Math.min(252, n));
    const sharpe = sdRet > 1e-12 ? (avgRet / sdRet) * ann : 0;
    const sortino = downSd > 1e-12 ? (avgRet / downSd) * ann : 0;
    const netPnl = equity - (initialCapital > 0 ? initialCapital : 100);
    const netPct = initialCapital > 0 ? (netPnl / initialCapital) * 100 : 0;
    const calmar = maxDdPct > 0.01 ? netPct / maxDdPct : netPct > 0 ? 5 : 0;
    const pf = grossLoss > 1e-12 ? grossProfit / grossLoss : grossProfit > 0 ? 99 : 0;

    return {
      sampleSize: n,
      netPnl: Number(netPnl.toFixed(4)),
      winRatePct: Number(((wins / n) * 100).toFixed(2)),
      expectancy: Number((netPnl / n).toFixed(4)),
      profitFactor: Number(pf.toFixed(2)),
      sharpe: Number(sharpe.toFixed(2)),
      sortino: Number(sortino.toFixed(2)),
      calmar: Number(calmar.toFixed(2)),
      maxDrawdownPct: Number(maxDdPct.toFixed(2)),
      maxRecoveryTrades,
      turnover: n,
    };
  }

  // Deterministic Mulberry32 PRNG for reproducible block bootstrap stress tests.
  function seededRng(seed = 8001) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function runBlockBootstrap(pnls = [], opts = {}) {
    const clean = Array.isArray(pnls) ? pnls.map(Number).filter(Number.isFinite) : [];
    const iterations = clamp(Math.round(opts.iterations || 200), 20, 1000);
    const blockSize = clamp(Math.round(opts.blockSize || 3), 1, Math.max(1, clean.length));
    const initialCapital = Number(opts.initialCapital || 100);
    const ruinPct = Number(opts.ruinPct || 25);
    if (clean.length < 5) {
      return { ok: false, reason: 'INSUFFICIENT_SAMPLES', sampleSize: clean.length };
    }
    const rng = seededRng(Number(opts.seed || 8001));
    const dds = [];
    const finals = [];
    let ruinCount = 0;

    for (let it = 0; it < iterations; it++) {
      const sample = [];
      while (sample.length < clean.length) {
        const start = Math.floor(rng() * clean.length);
        for (let k = 0; k < blockSize && sample.length < clean.length; k++) {
          sample.push(clean[(start + k) % clean.length]);
        }
      }
      const m = computeValidationMetrics(sample, initialCapital);
      dds.push(m.maxDrawdownPct);
      finals.push(initialCapital + m.netPnl);
      if (m.maxDrawdownPct >= ruinPct) ruinCount++;
    }
    dds.sort((a, b) => a - b);
    finals.sort((a, b) => a - b);
    const pick = (arr, q) => arr[clamp(Math.floor(arr.length * q), 0, arr.length - 1)];
    return {
      ok: true,
      iterations,
      blockSize,
      medianEquity: Number(pick(finals, 0.5).toFixed(2)),
      p5Equity: Number(pick(finals, 0.05).toFixed(2)),
      p95DrawdownPct: Number(pick(dds, 0.95).toFixed(2)),
      ruinProbabilityPct: Number(((ruinCount / iterations) * 100).toFixed(2)),
    };
  }

  function runWalkForwardValidation(bars = [], opts = {}) {
    const windowSize = Math.max(40, Number(opts.windowSize || 60));
    const step = Math.max(10, Number(opts.step || 20));
    const feeRate = Number.isFinite(Number(opts.feeRate)) ? Number(opts.feeRate) : 0.0006;
    if (!Array.isArray(bars) || bars.length < windowSize + 20) {
      return { ok: false, reason: 'INSUFFICIENT_BARS', windows: [], oosMetrics: computeValidationMetrics([], opts.initialCapital || 100) };
    }
    const windows = [];
    const oosPnls = [];
    const notional = Number(opts.notional || 50);

    for (let end = windowSize; end < bars.length - 5; end += step) {
      const slice = bars.slice(Math.max(0, end - windowSize), end);
      const sig = buildSmartSignal(slice, { feeRate, minScore: Number(opts.minScore || 55) });
      const futureBars = bars.slice(end, Math.min(bars.length, end + 6));
      if (sig.direction !== 'NO_TRADE' && futureBars.length > 0) {
        const dir = sig.direction === 'LONG' ? 1 : -1;
        const entry = sig.entry || futureBars[0].o;
        let exit = futureBars[futureBars.length - 1].c;
        for (const fb of futureBars) {
          if (sig.stopLoss && ((dir === 1 && fb.l <= sig.stopLoss) || (dir === -1 && fb.h >= sig.stopLoss))) {
            exit = sig.stopLoss;
            break;
          }
          if (sig.takeProfit && ((dir === 1 && fb.h >= sig.takeProfit) || (dir === -1 && fb.l <= sig.takeProfit))) {
            exit = sig.takeProfit;
            break;
          }
        }
        const gross = ((exit - entry) / entry) * dir * notional;
        const fee = notional * feeRate * 2;
        const pnl = gross - fee;
        oosPnls.push(pnl);
        windows.push({ index: end, direction: sig.direction, strategyId: sig.strategyId, pnl: Number(pnl.toFixed(4)) });
      }
    }

    return {
      ok: true,
      windows,
      oosMetrics: computeValidationMetrics(oosPnls, Number(opts.initialCapital || 100)),
    };
  }

  function runParameterSensitivity(bars = [], scores = [50, 58, 66]) {
    return scores.map((minScore) => {
      const wf = runWalkForwardValidation(bars, { minScore });
      return {
        minScore,
        sampleSize: wf.oosMetrics.sampleSize,
        expectancy: wf.oosMetrics.expectancy,
        maxDrawdownPct: wf.oosMetrics.maxDrawdownPct,
        profitFactor: wf.oosMetrics.profitFactor,
      };
    });
  }

  function runStressTest(pnls = [], opts = {}) {
    const clean = Array.isArray(pnls) ? pnls.map(Number).filter(Number.isFinite) : [];
    const extraFeePerTrade = Number(opts.extraFeePerTrade ?? 0.06);
    const gapShockUsdt = Number(opts.gapShockUsdt ?? 0.4);
    const stressed = clean.map((p, i) => p - extraFeePerTrade - (i % 7 === 0 && p < 0 ? gapShockUsdt : 0));
    return {
      baseline: computeValidationMetrics(clean, Number(opts.initialCapital || 100)),
      stressed: computeValidationMetrics(stressed, Number(opts.initialCapital || 100)),
      assumptions: { extraFeePerTrade, gapShockUsdt },
    };
  }

  function evaluateChampionChallenger(champion, challenger, opts = {}) {
    const minSample = Number(opts.minSampleSize ?? 30);
    const maxAllowedDd = Number(opts.maxAllowedDrawdownPct ?? 12);
    const reasons = [];

    if (!challenger || Number(challenger.sampleSize || 0) < minSample) {
      reasons.push(`SAMPLE_TOO_SMALL (${challenger?.sampleSize || 0} < ${minSample})`);
    }
    if ((challenger?.expectancy ?? -1) <= 0) {
      reasons.push('NON_POSITIVE_EXPECTANCY');
    }
    if ((challenger?.profitFactor ?? 0) < 1.15) {
      reasons.push('PROFIT_FACTOR_TOO_LOW');
    }
    if ((challenger?.maxDrawdownPct ?? 999) > maxAllowedDd) {
      reasons.push(`MAX_DRAWDOWN_EXCEEDED (${challenger?.maxDrawdownPct}% > ${maxAllowedDd}%)`);
    }
    if (champion && champion.sampleSize >= 10) {
      if ((challenger?.maxDrawdownPct ?? 999) > (champion.maxDrawdownPct || 0) * 1.15) {
        reasons.push('WORSE_DRAWDOWN_THAN_CHAMPION');
      }
      if ((challenger?.expectancy ?? 0) <= (champion.expectancy || 0) * 1.05) {
        reasons.push('NO_MEANINGFUL_EDGE_OVER_CHAMPION');
      }
    }

    return {
      promote: reasons.length === 0,
      status: reasons.length === 0 ? 'PROMOTE_TO_PAPER_CANDIDATE' : 'REJECTED',
      reasons,
      requiresHumanApproval: true,
    };
  }

  function detectStrategyDrift(baseline, recent) {
    if (!baseline || !recent || (recent.sampleSize || 0) < 5) {
      return { level: 'NONE', reasons: [], action: 'HOLD' };
    }
    const reasons = [];
    if (baseline.winRatePct - recent.winRatePct >= 18) reasons.push('WIN_RATE_DROP');
    if (recent.maxDrawdownPct >= Math.max(4, baseline.maxDrawdownPct * 1.8)) reasons.push('DRAWDOWN_EXPANSION');
    if (recent.expectancy < 0 && baseline.expectancy > 0) reasons.push('NEGATIVE_EXPECTANCY_FLIP');

    let level = 'NONE';
    let action = 'HOLD';
    if (reasons.length >= 2 || reasons.includes('NEGATIVE_EXPECTANCY_FLIP')) {
      level = 'CRITICAL';
      action = 'HALT_NEW_ENTRIES_REVIEW';
    } else if (reasons.length === 1) {
      level = 'WATCH';
      action = 'REDUCE_RISK_SIZE';
    }
    return { level, reasons, action };
  }

  function computePortfolioRisk(workspaceState, opts = {}) {
    const s = workspaceState && typeof workspaceState === 'object' ? workspaceState : {};
    const base = Math.max(1, Number(s.base || 100));
    const cash = Number(s.cash ?? base);
    const positions = Object.entries(s.positions || {})
      .filter(([, p]) => p && Number(p.qty) > 0 && Number(p.entry) > 0)
      .map(([source, p]) => {
        const price = Number(opts.prices?.[s.pair] || s.botMeta?.lastPrice || p.entry);
        const notional = Math.abs(p.qty * price);
        const signedNotional = notional * (p.side === -1 ? -1 : 1);
        const unrealized = (price - p.entry) * p.qty * (p.side === -1 ? -1 : 1);
        return { source, side: p.side, margin: Number(p.margin || 0), notional, signedNotional, unrealized, lev: Number(p.cfg?.lev || 1) };
      });

    const grossExposure = positions.reduce((a, p) => a + p.notional, 0);
    const netExposure = positions.reduce((a, p) => a + p.signedNotional, 0);
    const usedMargin = positions.reduce((a, p) => a + p.margin, 0);
    const unrealizedPnl = positions.reduce((a, p) => a + p.unrealized, 0);
    const equity = cash + unrealizedPnl;
    const marginUtilizationPct = equity > 0 ? (usedMargin / equity) * 100 : 100;
    const grossLeverage = equity > 0 ? grossExposure / equity : 0;
    const stressLoss5Pct = grossExposure * 0.05;
    const stressLoss10Pct = grossExposure * 0.1;

    return {
      positionCount: positions.length,
      equity: Number(equity.toFixed(2)),
      grossExposure: Number(grossExposure.toFixed(2)),
      netExposure: Number(netExposure.toFixed(2)),
      usedMargin: Number(usedMargin.toFixed(2)),
      marginUtilizationPct: Number(marginUtilizationPct.toFixed(2)),
      grossLeverage: Number(grossLeverage.toFixed(2)),
      stressLoss5Pct: Number(stressLoss5Pct.toFixed(2)),
      stressLoss10Pct: Number(stressLoss10Pct.toFixed(2)),
      positions,
    };
  }

  function computeDynamicPositionSize({
    equity = 100,
    riskPct = 1,
    entryPrice = 1,
    stopLoss = 0.99,
    maxMargin = 10,
    maxLeverage = 10,
    atrPct = null,
    lossStreak = 0,
  }) {
    if (!(equity > 0) || !(entryPrice > 0) || !(stopLoss > 0) || entryPrice === stopLoss) {
      return { qty: 0, notional: 0, margin: 0, effectiveLeverage: 0, riskUsdt: 0, throttle: 1 };
    }
    // Strictly anti-Martingale: throttle DOWN during losing streaks or high ATR.
    let throttle = 1;
    if (lossStreak >= 1) throttle *= 0.75;
    if (lossStreak >= 2) throttle *= 0.5;
    if (atrPct != null && atrPct > 2.2) throttle *= 0.65;
    const riskUsdt = equity * (clamp(riskPct, 0.25, 5) / 100) * throttle;
    const stopDist = Math.abs(entryPrice - stopLoss);
    const rawQty = riskUsdt / stopDist;
    const maxNotional = maxMargin * clamp(maxLeverage, 1, 30);
    const notional = Math.min(rawQty * entryPrice, maxNotional);
    const qty = notional / entryPrice;
    const margin = Math.min(maxMargin, notional / clamp(maxLeverage, 1, 30));
    return {
      qty: Number(qty.toFixed(6)),
      notional: Number(notional.toFixed(2)),
      margin: Number(margin.toFixed(2)),
      effectiveLeverage: Number((notional / Math.max(0.01, margin)).toFixed(2)),
      riskUsdt: Number(riskUsdt.toFixed(2)),
      throttle: Number(throttle.toFixed(2)),
      martingale: false,
    };
  }

  function evaluateCapitalGuardian(proposal, workspaceState, botState, opts = {}) {
    const s = workspaceState && typeof workspaceState === 'object' ? workspaceState : {};
    const blocks = [];
    const portfolio = computePortfolioRisk(s, opts);
    const maxPositions = Number(opts.maxConcurrentPositions ?? 2);
    const maxLeverage = Number(opts.maxLeverage ?? 20);
    const maxExposureRatio = Number(opts.maxExposureRatio ?? 6);
    const maxMarginUtilPct = Number(opts.maxMarginUtilizationPct ?? 75);
    const minRR = Number(opts.minRR ?? 1.05);
    const maxSpreadBps = Number(opts.maxSpreadBps ?? 30);
    const maxQuoteAgeMs = Number(opts.maxQuoteAgeMs ?? 20_000);
    const now = Number(opts.now || Date.now());

    if (opts.liveTradingRequested === true) blocks.push('LIVE_TRADING_DISABLED');
    if (s.locked) blocks.push('CAPITAL_PROTECTION_LOCKED');
    if (botState?.state === 'EMERGENCY_STOPPED') blocks.push('EMERGENCY_STOP_ACTIVE');
    if (portfolio.positionCount >= maxPositions && !proposal?.reduceOnly) blocks.push('MAX_CONCURRENT_POSITIONS');
    if (portfolio.marginUtilizationPct >= maxMarginUtilPct && !proposal?.reduceOnly) blocks.push('MARGIN_UTILIZATION_CAP');
    if (Number(proposal?.leverage || 0) > maxLeverage) blocks.push('MAX_LEVERAGE_EXCEEDED');
    if (Number(proposal?.notional || 0) + portfolio.grossExposure > portfolio.equity * maxExposureRatio && !proposal?.reduceOnly) {
      blocks.push('GROSS_EXPOSURE_CAP');
    }
    if (proposal?.quoteTs && Math.abs(now - Number(proposal.quoteTs)) > maxQuoteAgeMs) blocks.push('STALE_MARKET_DATA');
    if (Number(proposal?.spreadBps || 0) > maxSpreadBps) blocks.push('SPREAD_TOO_WIDE');
    if (proposal?.expectedRR != null && !proposal?.reduceOnly && Number(proposal.expectedRR) < minRR) blocks.push('POOR_NET_RR');
    if (opts.lossStreak >= 2 && !proposal?.reduceOnly) blocks.push('CONSECUTIVE_LOSS_LOCK');

    return {
      approved: blocks.length === 0,
      blocks,
      overrideAllowed: false,
      portfolio,
      reasonVi: blocks.length === 0 ? 'Vượt qua tất cả kiểm tra Capital Guardian.' : `Bị chặn bởi Capital Guardian: ${blocks.join(', ')}`,
      reasonEn: blocks.length === 0 ? 'Passed all Capital Guardian risk checks.' : `Blocked by Capital Guardian: ${blocks.join(', ')}`,
    };
  }

  function resolveExtendedBotState(bot, workspaceState, executionHealth, opts = {}) {
    const s = workspaceState && typeof workspaceState === 'object' ? workspaceState : {};
    const rawState = String(bot?.state || 'STOPPED').toUpperCase();
    if (bot?.lastError && /EMERGENCY/i.test(String(bot.lastError)) && rawState === 'STOPPED') return 'EMERGENCY_STOPPED';
    if (s.locked) return 'RISK_LOCKED';
    if (rawState === 'STOPPED') return 'STOPPED';
    if (rawState === 'PAUSED') return 'PAUSED';
    if (rawState === 'STALE' || executionHealth?.tickOverdue) return 'RECONNECTING';
    if (opts.recovering) return 'RECOVERING';
    if (bot?.execId) return 'EXECUTING';
    if (s.positions?.Bot) return 'MANAGING_POSITION';
    if (opts.phase && BOT_STATES.includes(opts.phase)) return opts.phase;
    return rawState === 'RUNNING' ? 'WAITING_SIGNAL' : 'STOPPED';
  }

  function runAgentCycle({ bars = [], workspaceState = {}, bot = {}, executionHealth = null, symbol = null, timeframe = null, spreadBps = 2, now = Date.now() } = {}) {
    const activeSymbol = symbol || workspaceState.pair || 'ZECUSDT';
    const activeFrame = timeframe || workspaceState.frame || '15m';
    const ind = computeV8Indicators(bars);
    const regime = detectMarketRegime(ind, { spreadBps });
    const signal = buildSmartSignal(bars, { symbol: activeSymbol, timeframe: activeFrame, spreadBps, now });
    const routed = routeAdaptiveStrategy(regime.regime);
    const portfolio = computePortfolioRisk(workspaceState, { prices: ind.price ? { [activeSymbol]: ind.price } : {} });
    const guardian = evaluateCapitalGuardian(
      {
        leverage: workspaceState.strategy?.lev || 5,
        notional: (workspaceState.strategy?.margin || 10) * (workspaceState.strategy?.lev || 5),
        spreadBps,
        expectedRR: signal.direction === 'NO_TRADE' ? null : signal.expectedRR,
        reduceOnly: false,
      },
      workspaceState,
      bot,
      { now }
    );
    const extendedState = resolveExtendedBotState(bot, workspaceState, executionHealth);
    const closedLogs = (Array.isArray(workspaceState.logs) ? workspaceState.logs : []).filter(
      (l) => l && Number.isFinite(Number(l.pl)) && Number(l.pl) !== 0
    );
    const coachMetrics = computeValidationMetrics(closedLogs.map((l) => Number(l.pl)), Number(workspaceState.base || 100));

    const agents = AGENT_DEFS.map((def) => {
      let status = 'OK';
      let summaryVi = '';
      let summaryEn = '';
      switch (def.id) {
        case 'market_scout':
          status = ind.ready ? 'OK' : 'DEGRADED';
          summaryVi = ind.ready ? `${ind.count} nến đóng hợp lệ (${activeSymbol} ${activeFrame}).` : 'Chờ đủ nến đóng.';
          summaryEn = ind.ready ? `${ind.count} valid closed candles (${activeSymbol} ${activeFrame}).` : 'Waiting for closed candles.';
          break;
        case 'market_analyst':
          status = ind.ready ? 'OK' : 'IDLE';
          summaryVi = ind.ready ? `RSI ${ind.rsi?.toFixed(1) ?? '—'} · ATR ${ind.atrPct?.toFixed(2) ?? '—'}% · RVOL ${ind.rvol?.toFixed(2) ?? '—'}` : 'Chưa đủ dữ liệu.';
          summaryEn = ind.ready ? `RSI ${ind.rsi?.toFixed(1) ?? '—'} · ATR ${ind.atrPct?.toFixed(2) ?? '—'}% · RVOL ${ind.rvol?.toFixed(2) ?? '—'}` : 'Insufficient data.';
          break;
        case 'regime_detector':
          summaryVi = `${regime.regime} (${regime.confidence}%)`;
          summaryEn = `${regime.regime} (${regime.confidence}%)`;
          break;
        case 'strategy_researcher':
          summaryVi = `${STRATEGY_REGISTRY.length} chiến lược trong thư viện (${STRATEGY_REGISTRY.filter((s) => s.status === 'RESEARCH_ONLY').length} nghiên cứu).`;
          summaryEn = `${STRATEGY_REGISTRY.length} registered strategies (${STRATEGY_REGISTRY.filter((s) => s.status === 'RESEARCH_ONLY').length} research-only).`;
          break;
        case 'strategy_validator':
          summaryVi = `Champion–Challenger đang bảo vệ (${coachMetrics.sampleSize} mẫu thực tế).`;
          summaryEn = `Champion–Challenger gates active (${coachMetrics.sampleSize} live/paper samples).`;
          break;
        case 'strategy_router':
          summaryVi = `Chọn: ${routed.selectedStrategy?.id || 'defensive-cash-filter'} · ${signal.direction}`;
          summaryEn = `Selected: ${routed.selectedStrategy?.id || 'defensive-cash-filter'} · ${signal.direction}`;
          break;
        case 'capital_guardian':
          status = guardian.approved ? 'APPROVED' : 'BLOCKED';
          summaryVi = guardian.reasonVi;
          summaryEn = guardian.reasonEn;
          break;
        case 'execution_trader':
          status = guardian.approved && signal.direction !== 'NO_TRADE' && extendedState === 'WAITING_SIGNAL' ? 'READY' : 'STANDBY';
          summaryVi = status === 'READY' ? 'Đủ điều kiện chờ xác nhận thực thi.' : 'Không gửi lệnh (LIVE=false, giữ an toàn).';
          summaryEn = status === 'READY' ? 'Eligible for paper/demo execution confirmation.' : 'Standing by (LIVE=false, fail-closed).';
          break;
        case 'position_manager':
          summaryVi = `${portfolio.positionCount} vị thế đang mở · ký quỹ ${portfolio.marginUtilizationPct}%`;
          summaryEn = `${portfolio.positionCount} open positions · margin ${portfolio.marginUtilizationPct}%`;
          break;
        case 'portfolio_optimizer':
          summaryVi = `Gross ${portfolio.grossExposure} USDT · Stress -5%: -${portfolio.stressLoss5Pct} USDT`;
          summaryEn = `Gross ${portfolio.grossExposure} USDT · -5% stress: -${portfolio.stressLoss5Pct} USDT`;
          break;
        case 'performance_coach':
          summaryVi = `Expectancy ${coachMetrics.expectancy} · PF ${coachMetrics.profitFactor} · DD ${coachMetrics.maxDrawdownPct}%`;
          summaryEn = `Expectancy ${coachMetrics.expectancy} · PF ${coachMetrics.profitFactor} · DD ${coachMetrics.maxDrawdownPct}%`;
          break;
        case 'system_supervisor':
          status = extendedState === 'RISK_LOCKED' || extendedState === 'RECONNECTING' ? 'WARN' : 'OK';
          summaryVi = `BOT=${extendedState} · LIVE=false · chế độ an toàn.`;
          summaryEn = `BOT=${extendedState} · LIVE=false · safety enforced.`;
          break;
      }
      return { ...def, status, summaryVi, summaryEn };
    });

    return {
      engineVersion: ENGINE_VERSION,
      symbol: activeSymbol,
      timeframe: activeFrame,
      extendedBotState: extendedState,
      regime,
      signal,
      routed,
      guardian,
      portfolio,
      coachMetrics,
      agents,
      liveTradingEnabled: false,
      paperOnly: true,
      generatedAt: now,
    };
  }

  function answerCopilotQuery(query, context = {}, lang = 'vi') {
    const q = String(query || '').toLowerCase().trim();
    const isEn = lang === 'en';
    const botState = context.extendedBotState || context.bot?.state || 'STOPPED';
    const guardian = context.guardian || { approved: false, blocks: [] };
    const signal = context.signal || {};
    const regime = context.regime || {};
    const strategyName = context.routed?.selectedStrategy?.[isEn ? 'nameEn' : 'nameVi'] || 'Defensive Cash Preservation';
    const metrics = context.coachMetrics || {};

    let answer = '';
    let topic = 'overview';

    if (/why|tại sao|không vào|no trade|skip|bỏ qua/.test(q)) {
      topic = 'no_trade';
      if (!guardian.approved && guardian.blocks?.length) {
        answer = isEn
          ? `No new trade is allowed because Capital Guardian blocked entry: ${guardian.blocks.join(', ')}. Risk controls cannot be overridden by the Copilot.`
          : `Hệ thống không vào lệnh mới vì Capital Guardian đang chặn: ${guardian.blocks.join(', ')}. Copilot không có quyền ghi đè rủi ro.`;
      } else {
        answer = isEn
          ? `Signal is ${signal.direction || 'NO_TRADE'} (internal score ${signal.signalScore ?? 0}/100, NOT win probability) under ${regime.regime || 'UNCERTAIN'}. Reason: ${signal.explainEn || 'Waiting for clearer edge after costs.'}`
          : `Tín hiệu hiện tại là ${signal.direction || 'NO_TRADE'} (điểm nội bộ ${signal.signalScore ?? 0}/100, KHÔNG phải xác suất thắng) trong chế độ ${regime.regime || 'UNCERTAIN'}. Lý do: ${signal.explainVi || 'Đang chờ lợi thế rõ ràng sau chi phí.'}`;
      }
    } else if (/bot|status|trạng thái|cron|24\/7|chạy/.test(q)) {
      topic = 'bot_status';
      answer = isEn
        ? `BOT state is ${botState}. Live trading is permanently disabled (LIVE_TRADING_ENABLED=false). Note: Serverless Vercel deployments rely on external cron ticks to run without a browser, not an always-on 24/7 loop.`
        : `Trạng thái BOT hiện tại: ${botState}. Giao dịch tiền thật luôn tắt (LIVE_TRADING_ENABLED=false). Lưu ý hạ tầng: trên Vercel serverless, chạy không cần trình duyệt phụ thuộc vào Cron bên ngoài gọi /api/bot?action=tick, không phải vòng lặp 24/7 liên tục.`;
    } else if (/risk|rủi ro|lock|khóa|bảo vệ/.test(q)) {
      topic = 'risk';
      answer = isEn
        ? `Capital Guardian status: ${guardian.approved ? 'APPROVED' : 'BLOCKED'} (${(guardian.blocks || []).join(', ') || 'no active blocks'}). Portfolio gross exposure: ${guardian.portfolio?.grossExposure ?? 0} USDT, margin utilization: ${guardian.portfolio?.marginUtilizationPct ?? 0}%.`
        : `Trạng thái Capital Guardian: ${guardian.approved ? 'CHO PHÉP' : 'ĐANG CHẶN'} (${(guardian.blocks || []).join(', ') || 'không có chặn'}). Tổng phơi nhiễm: ${guardian.portfolio?.grossExposure ?? 0} USDT, tỷ lệ ký quỹ: ${guardian.portfolio?.marginUtilizationPct ?? 0}%.`;
    } else if (/strategy|chiến lược|regime|chế độ/.test(q)) {
      topic = 'strategy';
      answer = isEn
        ? `Detected regime: ${regime.regime || 'UNCERTAIN'}. Adaptive Router selected "${strategyName}" from ${STRATEGY_REGISTRY.length} registered strategies (zero Martingale).`
        : `Chế độ nhận diện: ${regime.regime || 'UNCERTAIN'}. Bộ điều phối chọn "${strategyName}" trong ${STRATEGY_REGISTRY.length} chiến lược (tuyệt đối không Martingale).`;
    } else if (/fee|cost|phí|slippage|trượt giá/.test(q)) {
      topic = 'costs';
      answer = isEn
        ? `Estimated round-trip fee + slippage + spread cost is ${signal.estCostPct ?? 0.17}%. Entries are automatically filtered when expected reward is too thin to clear fees.`
        : `Chi phí khứ hồi ước tính (phí + trượt giá + spread) khoảng ${signal.estCostPct ?? 0.17}%. Hệ thống tự loại bỏ tín hiệu có biên lợi nhuận quá mỏng so với chi phí.`;
    } else if (/drawdown|drift|hiệu suất|performance/.test(q)) {
      topic = 'performance';
      answer = isEn
        ? `Current journal stats: ${metrics.sampleSize ?? 0} entries, Expectancy ${metrics.expectancy ?? 0}, Profit Factor ${metrics.profitFactor ?? 0}, Max DD ${metrics.maxDrawdownPct ?? 0}%.`
        : `Thống kê nhật ký hiện tại: ${metrics.sampleSize ?? 0} mẫu, Expectancy ${metrics.expectancy ?? 0}, Profit Factor ${metrics.profitFactor ?? 0}, Max DD ${metrics.maxDrawdownPct ?? 0}%.`;
    } else {
      answer = isEn
        ? `NEXO V8.0 Copilot (read-only): BOT=${botState}, Regime=${regime.regime || 'UNCERTAIN'}, Strategy=${strategyName}, Guardian=${guardian.approved ? 'OK' : 'BLOCKED'}. Ask about why no trade, risk, strategy, fees, or BOT status.`
        : `Copilot NEXO V8.0 (chỉ đọc): BOT=${botState}, Chế độ=${regime.regime || 'UNCERTAIN'}, Chiến lược=${strategyName}, Bảo vệ vốn=${guardian.approved ? 'ỔN' : 'CHẶN'}. Bạn có thể hỏi: tại sao không vào lệnh, rủi ro, chiến lược, phí, hoặc trạng thái BOT.`;
    }

    return {
      ok: true,
      topic,
      lang: isEn ? 'en' : 'vi',
      answer,
      deterministic: true,
      canPlaceOrders: false,
      canOverrideRisk: false,
      requiresPaidApi: false,
    };
  }

  const api = {
    ENGINE_VERSION,
    BOT_STATES,
    MARKET_REGIMES,
    AGENT_DEFS,
    STRATEGY_REGISTRY,
    computeV8Indicators,
    detectMarketRegime,
    buildSmartSignal,
    rankOpportunities,
    routeAdaptiveStrategy,
    computeValidationMetrics,
    runBlockBootstrap,
    runWalkForwardValidation,
    runParameterSensitivity,
    runStressTest,
    evaluateChampionChallenger,
    detectStrategyDrift,
    computePortfolioRisk,
    computeDynamicPositionSize,
    evaluateCapitalGuardian,
    resolveExtendedBotState,
    runAgentCycle,
    answerCopilotQuery,
  };

  root.NexoV8Engine = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window === 'undefined' ? globalThis : window);
