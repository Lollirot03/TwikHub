# TwikHub

**TwikHub** es una aplicación de escritorio rápida y ligera para Windows (construida con **Tauri v2**, **Rust** y **React + TypeScript**) diseñada para **descargar, vigilar, recortar y preparar contenido de Twitch, Kick y Web/Redes** listo para editar en tu programa de edición favorito o publicar directamente en YouTube Shorts, TikTok y Reels.

> Creado por **Lollirot03** · [Releases](https://github.com/Lollirot03/TwikHub/releases)

---

## Capturas de la aplicación

### Inicio En Vivo (Twitch & Kick)
![Inicio En Vivo](docs/screenshots/home.png)

### Vista de Canal, VODs y Clips
![Vista de Canal](docs/screenshots/channel.png)

### Radar 24/7 (Grabación automática en segundo plano)
![Radar 24/7](docs/screenshots/radar-247.png)

### Descargador Web Universal
![Web & Redes](docs/screenshots/web-downloader.png)

---

## Funciones principales

### 1. Explorar (Twitch, Kick, Web & Lotes)
- **Inicio En Vivo:** Monitoreo en tiempo real de tus canales seguidos en Twitch y Kick con reproductor nativo integrado.
- **Descarga de Directos, VODs y Clips:** Soporte para descarga directa 1-clic o avanzada (calidad, recorte por tramo, formato MP4/MOV/MOV PCM/MKV/TS, Ad-Skip y plantillas de nombre).
- **Descarga DVR desde minuto 0:** Posibilidad de capturar streams en vivo desde el inicio cuando el DVR está disponible.
- **Web & Redes:** Extracción y descarga de vídeo, audio y galerías desde YouTube, TikTok, Instagram, X/Twitter, Reddit y enlaces `.m3u8` directos.
- **Descarga por Lotes:** Selección múltiple de VODs y clips con vista previa.

### 2. Radar 24/7 (Daemon automático)
- **Vigilancia continua en segundo plano** (minimizable a la bandeja del sistema de Windows).
- **Filtros por regla:** Categoría/juego, palabras clave incluidas, exclusión negativa por título (`rerun`, `repetición`, etc.), límite de espacio libre mínimo en disco y notificaciones por Windows o Discord Webhook.
- **Control en vivo:** Indicador en tiempo real de descarga vs. post-procesado FFmpeg y botón `⏹ Guardar` para cerrar limpiamente una grabación en curso.

### 3. Estudio Pro & Compresor
- **Clips 9:16:** Editor vertical integrado con capas, recorte preciso en línea de tiempo, detección de picos de audio (Hype) y detección de silencios largos.
- **Subtítulos Alfa (SRT / Whisper):** Generación y renderizado de subtítulos estilizados.
- **Compresor Pro:** Compresión por calidad (CRF/CQ) o peso objetivo (MB) con aceleración por hardware (NVENC / QSV / AMF), normalización de volumen (`-14 LUFS` / `-16 LUFS`) y vista previa rápida.

### 4. Actividad, Respaldo y Auto-Actualización
- **Cola en tiempo real:** Límite dinámico de velocidad (MB/s), rescate de capturas temporales interrumpidas, verificación de integridad y extracción rápida de audio MP3 o fotograma PNG.
- **5 Temas de superficie + 5 acentos** y paleta rápida (`Ctrl+K`).
- **Backup completo (`.json`):** Exporta e importa todas tus reglas, canales y ajustes.
- **Actualizaciones automáticas:** Comprobación e instalación en 1 clic desde **Ajustes → Actualizaciones Automáticas (GitHub Releases)**.

---

## Descarga e Instalación

1. Ve a la página de [**Releases**](https://github.com/Lollirot03/TwikHub/releases/latest).
2. Descarga la opción que prefieras:
   - **Instalador Windows:** `TwikHub_x.x.x_x64-setup.exe` (o `.msi`) — recomendado para recibir actualizaciones automáticas dentro de la app.
   - **Versión Portable:** `TwikHub_x.x.x_Portable.zip` — descomprimir y ejecutar `TwikHub.exe`.

---

## Desarrollo local

Requisitos: **Node.js 20+**, **Rust (stable)** y **FFmpeg** en `resources/bin/ffmpeg.exe` (para compilar el paquete completo).

```bash
# Instalar dependencias
npm install

# Modo desarrollo
npm run tauri dev

# Compilar frontend + tests Rust
npm run build
cargo test --manifest-path src-tauri/Cargo.toml

# Generar ejecutable, portable (.zip) e instaladores (.exe / .msi) en release/
npm run build:all
```

---

Desarrollado por **Lollirot03**
