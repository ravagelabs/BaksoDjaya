const API_URL = import.meta.env.VITE_API_URL || "";

// fetch ke backend dengan cookie sesi Better Auth. Melempar Error berisi pesan dari server.
export async function api(path, { method = "GET", body, timeout } = {}) {
  const options = { method, credentials: "include" };
  if (body !== undefined) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(body);
  }
  if (timeout) options.signal = AbortSignal.timeout(timeout);
  let res;
  try {
    res = await fetch(`${API_URL}${path}`, options);
  } catch (e) {
    // Tidak ada balasan dari server (internet putus / terlalu lama)
    throw Object.assign(new Error("Koneksi ke server terputus."), { noResponse: true, cause: e });
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `Permintaan gagal (${res.status})`);
  return json;
}
