import os
import sys
import json
import base64
import sqlite3
import shutil
import tempfile
import ctypes
import re
from ctypes import wintypes

class DATA_BLOB(ctypes.Structure):
    _fields_ = [
        ("cbData", wintypes.DWORD),
        ("pbData", ctypes.POINTER(ctypes.c_byte))
    ]

def dpapi_unprotect(encrypted_bytes: bytes) -> bytes:
    try:
        import win32crypt
        return win32crypt.CryptUnprotectData(encrypted_bytes, None, None, None, 0)[1]
    except Exception:
        pass

    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32

    in_blob = DATA_BLOB()
    in_blob.cbData = len(encrypted_bytes)
    in_blob.pbData = ctypes.cast(ctypes.c_char_p(encrypted_bytes), ctypes.POINTER(ctypes.c_byte))

    out_blob = DATA_BLOB()

    ret = crypt32.CryptUnprotectData(
        ctypes.byref(in_blob),
        None,
        None,
        None,
        None,
        0,
        ctypes.byref(out_blob)
    )
    if not ret:
        raise RuntimeError(f"CryptUnprotectData failed with error code: {ctypes.GetLastError()}")

    data = ctypes.string_at(out_blob.pbData, out_blob.cbData)
    kernel32.LocalFree(out_blob.pbData)
    return data

def get_chromium_master_key(user_data_path):
    local_state_path = os.path.join(user_data_path, "Local State")
    if not os.path.exists(local_state_path):
        return None
    with open(local_state_path, "r", encoding="utf-8") as f:
        local_state = json.load(f)
    encrypted_key_b64 = local_state.get("os_crypt", {}).get("encrypted_key")
    if not encrypted_key_b64:
        return None
    encrypted_key = base64.b64decode(encrypted_key_b64)[5:]
    master_key = dpapi_unprotect(encrypted_key)
    return master_key

class BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.ULONG),
        ("dwInfoVersion", wintypes.ULONG),
        ("pbNonce", ctypes.c_void_p),
        ("cbNonce", wintypes.ULONG),
        ("pbAuthData", ctypes.c_void_p),
        ("cbAuthData", wintypes.ULONG),
        ("pbTag", ctypes.c_void_p),
        ("cbTag", wintypes.ULONG),
        ("pbMacContext", ctypes.c_void_p),
        ("cbMacContext", wintypes.ULONG),
        ("cbAAD", wintypes.ULONG),
        ("cbData", ctypes.c_ulonglong),
        ("dwFlags", wintypes.ULONG),
    ]

def decrypt_aes_gcm(key: bytes, nonce: bytes, ciphertext: bytes, tag: bytes) -> bytes:
    bcrypt = ctypes.windll.bcrypt
    hAlg = wintypes.HANDLE()
    hKey = wintypes.HANDLE()
    BCRYPT_AES_ALGORITHM = ctypes.create_unicode_buffer("AES")
    BCRYPT_CHAIN_MODE_GCM = ctypes.create_unicode_buffer("ChainingModeGCM")
    BCRYPT_CHAINING_MODE = ctypes.create_unicode_buffer("ChainingMode")
    
    status = bcrypt.BCryptOpenAlgorithmProvider(ctypes.byref(hAlg), BCRYPT_AES_ALGORITHM, None, 0)
    if status != 0:
        raise RuntimeError(f"BCryptOpenAlgorithmProvider failed: {status}")
    
    status = bcrypt.BCryptSetProperty(
        hAlg,
        BCRYPT_CHAINING_MODE,
        ctypes.cast(BCRYPT_CHAIN_MODE_GCM, ctypes.c_void_p),
        ctypes.sizeof(BCRYPT_CHAIN_MODE_GCM),
        0
    )
    if status != 0:
        bcrypt.BCryptCloseAlgorithmProvider(hAlg, 0)
        raise RuntimeError(f"BCryptSetProperty failed: {status}")
        
    status = bcrypt.BCryptGenerateSymmetricKey(
        hAlg,
        ctypes.byref(hKey),
        None,
        0,
        ctypes.cast(ctypes.c_char_p(key), ctypes.POINTER(ctypes.c_ubyte)),
        len(key),
        0
    )
    if status != 0:
        bcrypt.BCryptCloseAlgorithmProvider(hAlg, 0)
        raise RuntimeError(f"BCryptGenerateSymmetricKey failed: {status}")
        
    auth_info = BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO()
    auth_info.cbSize = ctypes.sizeof(BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO)
    auth_info.dwInfoVersion = 1
    auth_info.pbNonce = ctypes.cast(ctypes.c_char_p(nonce), ctypes.c_void_p)
    auth_info.cbNonce = len(nonce)
    auth_info.pbTag = ctypes.cast(ctypes.c_char_p(tag), ctypes.c_void_p)
    auth_info.cbTag = len(tag)
    
    cbPlainText = wintypes.ULONG()
    plain_buf = ctypes.create_string_buffer(len(ciphertext))
    
    status = bcrypt.BCryptDecrypt(
        hKey,
        ctypes.cast(ctypes.c_char_p(ciphertext), ctypes.POINTER(ctypes.c_ubyte)),
        len(ciphertext),
        ctypes.byref(auth_info),
        None,
        0,
        ctypes.cast(plain_buf, ctypes.POINTER(ctypes.c_ubyte)),
        len(ciphertext),
        ctypes.byref(cbPlainText),
        0
    )
    
    bcrypt.BCryptDestroyKey(hKey)
    bcrypt.BCryptCloseAlgorithmProvider(hAlg, 0)
    
    if status != 0:
        raise RuntimeError(f"BCryptDecrypt failed: {status:#x}")
    return plain_buf.raw[:cbPlainText.value]

def extract_cookie(browser_name):
    local_app_data = os.environ.get("LOCALAPPDATA", "")
    paths = {
        "brave": os.path.join(local_app_data, "BraveSoftware", "Brave-Browser", "User Data"),
        "chrome": os.path.join(local_app_data, "Google", "Chrome", "User Data"),
        "edge": os.path.join(local_app_data, "Microsoft", "Edge", "User Data"),
        "webview": os.path.join(local_app_data, "com.devlollirot.twikhub", "EBWebView"),
        "twikhub": os.path.join(local_app_data, "com.devlollirot.twikhub", "EBWebView"),
    }
    user_data = paths.get(browser_name)
    if not user_data or not os.path.exists(user_data):
        return {"error": f"Navegador {browser_name} no encontrado en el sistema."}
        
    try:
        master_key = get_chromium_master_key(user_data)
    except Exception as e:
        return {"error": f"Error al obtener clave de {browser_name}: {e}"}
        
    if not master_key:
        return {"error": f"No se pudo descifrar la clave maestra de {browser_name}."}
        
    profiles = ["Default"]
    try:
        for entry in os.listdir(user_data):
            if entry.startswith("Profile ") and os.path.isdir(os.path.join(user_data, entry)):
                profiles.append(entry)
    except Exception:
        pass
        
    for p in profiles:
        cookie_path = os.path.join(user_data, p, "Network", "Cookies")
        if not os.path.exists(cookie_path):
            continue
            
        fd, temp_copy = tempfile.mkstemp(prefix=f"twikhub_{browser_name}_", suffix=".sqlite")
        os.close(fd)
        try:
            try:
                shutil.copy2(cookie_path, temp_copy)
            except PermissionError:
                return {"error": f"{browser_name.capitalize()} está actualmente abierto y bloquea la base de datos de cookies. Por favor, ciérralo por 3 segundos para importar tu sesión o usa 'Iniciar sesión con el navegador interno'."}
            except Exception as e:
                return {"error": f"Error al acceder a las cookies de {browser_name}: {e}"}

            conn = sqlite3.connect(temp_copy)
            cursor = conn.cursor()
            cursor.execute("SELECT name, encrypted_value FROM cookies WHERE host_key LIKE '%twitch.tv%' AND name = 'auth-token'")
            rows = cursor.fetchall()
            conn.close()
            
            for name, enc_val in rows:
                if enc_val[:3] in (b"v10", b"v11"):
                    nonce = enc_val[3:15]
                    ciphertext = enc_val[15:-16]
                    tag = enc_val[-16:]
                    token_bytes = decrypt_aes_gcm(master_key, nonce, ciphertext, tag)
                    token_str = token_bytes.decode("utf-8", errors="ignore").strip()
                    
                    # Modern Chromium / WebView2 adds a 32-byte binary prefix to decrypted cookies.
                    # Twitch auth-tokens are 30-char alphanumeric strings: [a-z0-9]{30}
                    match = re.search(r'[a-z0-9]{30}', token_str)
                    if match:
                        return {"token": match.group(0), "browser": browser_name}
                    elif token_str and len(token_str) >= 25:
                        return {"token": token_str, "browser": browser_name}
        except Exception as e:
            return {"error": f"Error al descifrar cookie de {browser_name}: {e}"}
        finally:
            if os.path.exists(temp_copy):
                try:
                    os.remove(temp_copy)
                except:
                    pass
                    
    return {"error": f"No se encontró una sesión activa de Twitch en {browser_name}. Inicia sesión en Twitch primero o usa el navegador interno."}

if __name__ == "__main__":
    b = sys.argv[1].lower() if len(sys.argv) > 1 else "edge"
    print(json.dumps(extract_cookie(b)))
