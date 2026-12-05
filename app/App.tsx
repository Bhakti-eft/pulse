import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import {
  CallStateResponse,
  DEFAULT_API_URL,
  endCall,
  getListeners,
  getWallet,
  Listener,
  requestOtp,
  sendHeartbeat,
  startCall,
  topUpWallet,
  verifyOtp,
} from './src/api';

function formatDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function App() {
  const [baseUrl, setBaseUrl] = useState(DEFAULT_API_URL);
  const [phone, setPhone] = useState('+910000000001');
  const [otpCode, setOtpCode] = useState('');
  const [devOtp, setDevOtp] = useState<string | null>(null);
  const [otpRequested, setOtpRequested] = useState(false);

  const [token, setToken] = useState<string | null>(null);
  const [balance, setBalance] = useState<number>(0);
  const [listeners, setListeners] = useState<Listener[]>([]);

  const [activeCall, setActiveCall] = useState<CallStateResponse | null>(null);
  const [displaySeconds, setDisplaySeconds] = useState<number>(0);
  const [endedCall, setEndedCall] = useState<CallStateResponse | null>(null);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [logs, setLogs] = useState<string[]>([]);

  // Ref guard prevents rapid double-taps from launching two startCall requests
  const startingCallRef = useRef(false);

  const cleanBaseUrl = baseUrl.trim().replace(/\/+$/, '');

  const addLog = (message: string) => {
    const time = new Date().toLocaleTimeString();
    const entry = `[${time}] ${message}`;
    console.log(`[PULSE] ${entry}`);
    setLogs((prev) => [entry, ...prev].slice(0, 20));
  };

  const loadHomeData = async (authToken: string) => {
    const [walletData, listenerData] = await Promise.all([
      getWallet(cleanBaseUrl, authToken),
      getListeners(cleanBaseUrl, authToken),
    ]);
    setBalance(walletData.balance);
    setListeners(listenerData.listeners);
    addLog(`Wallet loaded: balance = ₹${walletData.balance}`);
  };

  const handleRequestOtp = async () => {
    setErrorMsg(null);
    setLoading(true);
    addLog(`Requesting OTP for ${phone.trim()}...`);
    try {
      const res = await requestOtp(cleanBaseUrl, phone.trim());
      setOtpRequested(true);
      setDevOtp(res.dev_otp ?? null);
      addLog(`OTP sent${res.dev_otp ? ` (dev_otp: ${res.dev_otp})` : ''}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to request OTP';
      setErrorMsg(msg);
      addLog(`OTP request failed: ${msg}`);
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async () => {
    setErrorMsg(null);
    setLoading(true);
    addLog(`Verifying OTP for ${phone.trim()}...`);
    try {
      const res = await verifyOtp(cleanBaseUrl, phone.trim(), otpCode.trim());
      setToken(res.token);
      setBalance(res.user.balance);
      addLog(`Logged in as ${res.user.phone} | initial balance = ₹${res.user.balance}`);
      await loadHomeData(res.token);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to verify OTP';
      setErrorMsg(msg);
      addLog(`OTP verify failed: ${msg}`);
    } finally {
      setLoading(false);
    }
  };

  const handleTopUp = async (amount: number) => {
    if (!token) return;
    setErrorMsg(null);
    setLoading(true);
    try {
      const res = await topUpWallet(cleanBaseUrl, token, amount);
      setBalance(res.balance);
      addLog(`Top-up +₹${amount} -> new balance = ₹${res.balance}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Top-up failed';
      setErrorMsg(msg);
      addLog(`Top-up failed: ${msg}`);
    } finally {
      setLoading(false);
    }
  };

  const handleStartCall = async (listener: Listener) => {
    if (!token || startingCallRef.current) return;
    startingCallRef.current = true;
    setErrorMsg(null);
    setLoading(true);
    addLog(`Starting call to ${listener.name}...`);
    try {
      const idempotencyKey = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const callState = await startCall(cleanBaseUrl, token, listener.id, idempotencyKey);
      setBalance(callState.balance);
      setDisplaySeconds(callState.elapsed_seconds);
      setEndedCall(null);
      setActiveCall(callState);
      addLog(
        `Call connected (${listener.name}) | min ${callState.billed_minutes} billed | balance = ₹${callState.balance}`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not start call';
      setErrorMsg(msg);
      addLog(`Start call error: ${msg}`);
    } finally {
      startingCallRef.current = false;
      setLoading(false);
    }
  };

  const handleEndCall = async () => {
    if (!token || !activeCall) return;
    setErrorMsg(null);
    setLoading(true);
    try {
      const finalState = await endCall(cleanBaseUrl, token, activeCall.call_id);
      setBalance(finalState.balance);
      setActiveCall(null);
      setEndedCall(finalState);
      addLog(
        `Call ended (${finalState.end_reason}) | total = ₹${finalState.total_charged} | balance = ₹${finalState.balance}`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not end call';
      setErrorMsg(msg);
      addLog(`End call error: ${msg}`);
    } finally {
      setLoading(false);
    }
  };

  // Local 1s display ticker + 15s server heartbeat while call is active
  useEffect(() => {
    if (!token || !activeCall) return;

    const tickTimer = setInterval(() => {
      setDisplaySeconds((prev) => prev + 1);
    }, 1000);

    const heartbeatTimer = setInterval(async () => {
      try {
        const hb = await sendHeartbeat(cleanBaseUrl, token, activeCall.call_id);
        setBalance(hb.balance);
        setDisplaySeconds(hb.elapsed_seconds);
        addLog(
          `Heartbeat: ${hb.elapsed_seconds}s | min ${hb.billed_minutes} (₹${hb.total_charged}) | balance = ₹${hb.balance} | ${hb.status}${hb.end_reason ? ` (${hb.end_reason})` : ''}`
        );
        if (hb.status === 'ended') {
          setActiveCall(null);
          setEndedCall({ ...hb, listener_name: activeCall.listener_name });
        } else {
          setActiveCall((prev) =>
            prev ? { ...prev, ...hb, listener_name: prev.listener_name } : null
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Heartbeat failed';
        setErrorMsg(msg);
        addLog(`Heartbeat error: ${msg}`);
      }
    }, 15_000);

    return () => {
      clearInterval(tickTimer);
      clearInterval(heartbeatTimer);
    };
  }, [token, activeCall?.call_id, cleanBaseUrl]);

  const handleBackToWallet = async () => {
    setEndedCall(null);
    setErrorMsg(null);
    if (token) {
      try {
        await loadHomeData(token);
      } catch {
        // Ignore refresh error on return
      }
    }
  };

  const handleLogout = () => {
    setToken(null);
    setActiveCall(null);
    setEndedCall(null);
    setOtpRequested(false);
    setOtpCode('');
    setDevOtp(null);
    setErrorMsg(null);
  };

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar style="dark" />
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={styles.brand}>Pulse</Text>
        <Text style={styles.subtitle}>Paid Audio Calls • ₹1 / started minute</Text>

        {errorMsg ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{errorMsg}</Text>
          </View>
        ) : null}

        {/* 1. LOGIN SCREEN */}
        {!token ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Sign in with OTP</Text>

            <Text style={styles.label}>Backend URL</Text>
            <TextInput
              style={styles.input}
              value={baseUrl}
              onChangeText={setBaseUrl}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="http://localhost:3000"
            />
            <Text style={styles.hint}>
              Use your computer LAN IP (e.g. http://192.168.1.x:3000) on a physical phone.
            </Text>

            <Text style={styles.label}>Phone Number</Text>
            <TextInput
              style={styles.input}
              value={phone}
              onChangeText={setPhone}
              keyboardType="phone-pad"
              placeholder="+910000000001"
            />

            <TouchableOpacity
              style={[styles.button, loading && styles.buttonDisabled]}
              onPress={handleRequestOtp}
              disabled={loading}
            >
              <Text style={styles.buttonText}>
                {otpRequested ? 'Resend OTP' : 'Send OTP'}
              </Text>
            </TouchableOpacity>

            {devOtp ? (
              <TouchableOpacity
                style={styles.devBanner}
                onPress={() => setOtpCode(devOtp)}
              >
                <Text style={styles.devBannerText}>
                  Mock SMS OTP: {devOtp} (tap to autofill)
                </Text>
              </TouchableOpacity>
            ) : null}

            {otpRequested ? (
              <>
                <Text style={styles.label}>Enter 6-digit OTP</Text>
                <TextInput
                  style={styles.input}
                  value={otpCode}
                  onChangeText={setOtpCode}
                  keyboardType="number-pad"
                  placeholder="123456"
                  maxLength={6}
                />
                <TouchableOpacity
                  style={[styles.button, styles.primaryAction, loading && styles.buttonDisabled]}
                  onPress={handleVerifyOtp}
                  disabled={loading || otpCode.trim().length === 0}
                >
                  <Text style={styles.buttonText}>Verify & Login</Text>
                </TouchableOpacity>
              </>
            ) : null}
          </View>
        ) : activeCall ? (
          /* 3. IN-CALL SCREEN */
          <View style={styles.card}>
            <View style={styles.liveBadge}>
              <Text style={styles.liveBadgeText}>CONNECTED • MOCK AUDIO</Text>
            </View>
            <Text style={styles.callName}>{activeCall.listener_name || 'Asha'}</Text>
            <Text style={styles.timer}>{formatDuration(displaySeconds)}</Text>

            <View style={styles.statsRow}>
              <View style={styles.statBox}>
                <Text style={styles.statLabel}>Server Balance</Text>
                <Text style={styles.statValue}>₹{activeCall.balance}</Text>
              </View>
              <View style={styles.statBox}>
                <Text style={styles.statLabel}>Billed Minutes</Text>
                <Text style={styles.statValue}>
                  {activeCall.billed_minutes} min (₹{activeCall.total_charged})
                </Text>
              </View>
            </View>

            <Text style={styles.hintCenter}>
              {activeCall.balance === 0
                ? 'Balance is ₹0 — call will auto-end when this paid minute finishes.'
                : 'Sending server heartbeat every 15s. Call auto-ends when balance hits ₹0.'}
            </Text>

            <TouchableOpacity
              style={[styles.button, styles.endButton, loading && styles.buttonDisabled]}
              onPress={handleEndCall}
              disabled={loading}
            >
              <Text style={styles.buttonText}>End Call</Text>
            </TouchableOpacity>
          </View>
        ) : endedCall ? (
          /* 4. CALL ENDED SUMMARY */
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Call Ended</Text>
            <Text style={styles.endedReason}>
              {endedCall.end_reason === 'insufficient_balance'
                ? 'Your wallet balance reached ₹0. Call ended automatically.'
                : 'You ended the call.'}
            </Text>

            <View style={styles.statsRow}>
              <View style={styles.statBox}>
                <Text style={styles.statLabel}>Duration</Text>
                <Text style={styles.statValue}>{formatDuration(endedCall.elapsed_seconds)}</Text>
              </View>
              <View style={styles.statBox}>
                <Text style={styles.statLabel}>Total Charged</Text>
                <Text style={styles.statValue}>₹{endedCall.total_charged}</Text>
              </View>
              <View style={styles.statBox}>
                <Text style={styles.statLabel}>Balance</Text>
                <Text style={styles.statValue}>₹{endedCall.balance}</Text>
              </View>
            </View>

            <TouchableOpacity style={styles.button} onPress={handleBackToWallet}>
              <Text style={styles.buttonText}>Back to Wallet</Text>
            </TouchableOpacity>
          </View>
        ) : (
          /* 2. HOME / WALLET & LISTENERS SCREEN */
          <>
            <View style={styles.card}>
              <View style={styles.rowBetween}>
                <View>
                  <Text style={styles.statLabel}>Wallet Balance</Text>
                  <Text style={styles.balanceBig}>₹{balance}</Text>
                </View>
                <TouchableOpacity onPress={handleLogout}>
                  <Text style={styles.linkText}>Logout</Text>
                </TouchableOpacity>
              </View>

              <Text style={styles.label}>Mock Top-Up</Text>
              <View style={styles.topupRow}>
                {[1, 2, 5, 10].map((amt) => (
                  <TouchableOpacity
                    key={amt}
                    style={[styles.topupChip, loading && styles.buttonDisabled]}
                    onPress={() => handleTopUp(amt)}
                    disabled={loading}
                  >
                    <Text style={styles.topupChipText}>+ ₹{amt}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>

            <View style={styles.card}>
              <Text style={styles.cardTitle}>Available Listeners</Text>
              {listeners.map((listener) => (
                <View key={listener.id} style={styles.listenerRow}>
                  <View>
                    <Text style={styles.listenerName}>{listener.name}</Text>
                    <Text style={styles.hint}>Auto-accepts • ₹1/min</Text>
                  </View>
                  <TouchableOpacity
                    style={[
                      styles.callButton,
                      (loading || balance < 1) && styles.buttonDisabled,
                    ]}
                    onPress={() => handleStartCall(listener)}
                    disabled={loading || balance < 1}
                  >
                    <Text style={styles.buttonText}>Call {listener.name}</Text>
                  </TouchableOpacity>
                </View>
              ))}
              {balance < 1 ? (
                <Text style={styles.hint}>Top up at least ₹1 above to place a call.</Text>
              ) : null}
            </View>
          </>
        )}

        {loading ? <ActivityIndicator style={{ marginTop: 12 }} size="small" color="#2563eb" /> : null}

        {logs.length > 0 ? (
          <View style={styles.logCard}>
            <View style={styles.rowBetween}>
              <Text style={styles.logTitle}>Live Activity Log</Text>
              <TouchableOpacity onPress={() => setLogs([])}>
                <Text style={styles.linkText}>Clear</Text>
              </TouchableOpacity>
            </View>
            {logs.map((entry, idx) => (
              <Text key={`${idx}-${entry}`} style={styles.logLine}>
                {entry}
              </Text>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f8fafc' },
  container: { padding: 20, paddingTop: 40, maxWidth: 480, width: '100%', alignSelf: 'center' },
  brand: { fontSize: 32, fontWeight: '800', color: '#0f172a' },
  subtitle: { fontSize: 14, color: '#475569', marginBottom: 20 },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 18,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  cardTitle: { fontSize: 18, fontWeight: '700', color: '#0f172a', marginBottom: 12 },
  label: { fontSize: 13, fontWeight: '600', color: '#334155', marginTop: 10, marginBottom: 6 },
  input: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    padding: 12,
    fontSize: 15,
    backgroundColor: '#f8fafc',
  },
  hint: { fontSize: 12, color: '#64748b', marginTop: 4 },
  hintCenter: { fontSize: 12, color: '#64748b', textAlign: 'center', marginVertical: 12 },
  button: {
    backgroundColor: '#2563eb',
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 14,
  },
  primaryAction: { backgroundColor: '#059669' },
  endButton: { backgroundColor: '#dc2626' },
  callButton: {
    backgroundColor: '#059669',
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 18,
  },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: '#ffffff', fontWeight: '700', fontSize: 15 },
  devBanner: {
    marginTop: 12,
    padding: 10,
    borderRadius: 8,
    backgroundColor: '#fef3c7',
    borderWidth: 1,
    borderColor: '#fcd34d',
  },
  devBannerText: { color: '#92400e', fontWeight: '600', fontSize: 13, textAlign: 'center' },
  errorBox: {
    backgroundColor: '#fee2e2',
    borderColor: '#fca5a5',
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginBottom: 14,
  },
  errorText: { color: '#991b1b', fontSize: 13, fontWeight: '600' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  balanceBig: { fontSize: 34, fontWeight: '800', color: '#0f172a', marginTop: 2 },
  linkText: { color: '#2563eb', fontWeight: '600', fontSize: 14 },
  topupRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  topupChip: {
    backgroundColor: '#eff6ff',
    borderColor: '#bfdbfe',
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  topupChipText: { color: '#1d4ed8', fontWeight: '700', fontSize: 14 },
  listenerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
  },
  listenerName: { fontSize: 17, fontWeight: '700', color: '#0f172a' },
  liveBadge: {
    alignSelf: 'center',
    backgroundColor: '#dcfce7',
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 999,
    marginBottom: 10,
  },
  liveBadgeText: { color: '#166534', fontWeight: '700', fontSize: 11 },
  callName: { fontSize: 26, fontWeight: '800', color: '#0f172a', textAlign: 'center' },
  timer: {
    fontSize: 44,
    fontWeight: '800',
    color: '#2563eb',
    textAlign: 'center',
    marginVertical: 12,
    fontVariant: ['tabular-nums'],
  },
  statsRow: { flexDirection: 'row', justifyContent: 'space-around', marginVertical: 10 },
  statBox: { alignItems: 'center' },
  statLabel: { fontSize: 12, color: '#64748b' },
  statValue: { fontSize: 16, fontWeight: '700', color: '#0f172a', marginTop: 2 },
  endedReason: { fontSize: 14, color: '#334155', marginBottom: 12 },
  logCard: {
    backgroundColor: '#0f172a',
    borderRadius: 12,
    padding: 14,
    marginTop: 4,
    marginBottom: 24,
  },
  logTitle: { color: '#e2e8f0', fontWeight: '700', fontSize: 13, marginBottom: 8 },
  logLine: { color: '#94a3b8', fontSize: 11, fontFamily: 'monospace', marginBottom: 4 },
});
