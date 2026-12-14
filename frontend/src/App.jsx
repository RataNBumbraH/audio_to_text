import { useEffect, useRef, useState } from "react";
import "./App.css";

const API_URL = import.meta.env.VITE_API_URL;
const MAX_FILE_MB = 500;

export default function App() {
  const [file, setFile] = useState(null);
  const [audioUrl, setAudioUrl] = useState("");
  const [mode, setMode] = useState("clean");
  const [language, setLanguage] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [recording, setRecording] = useState(false);
  const [copied, setCopied] = useState(false);
  const recorderRef = useRef(null);

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setAudioUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const selectFile = (selected) => {
    if (!selected) return;
    if (selected.size > MAX_FILE_MB * 1024 * 1024) {
      setError(`File is larger than ${MAX_FILE_MB} MB.`);
      return;
    }
    setFile(selected);
    setText("");
    setError("");
  };

  const startRecording = async () => {
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      const chunks = [];
      recorder.ondataavailable = (e) => chunks.push(e.data);
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        const ext = recorder.mimeType.includes("mp4") ? "m4a" : "webm";
        const blob = new Blob(chunks, { type: recorder.mimeType });
        selectFile(new File([blob], `recording.${ext}`, { type: blob.type }));
      };
      recorder.start();
      recorderRef.current = recorder;
      setRecording(true);
    } catch {
      setError("Could not access the microphone. Please allow permission.");
    }
  };

  const stopRecording = () => {
    recorderRef.current?.stop();
    setRecording(false);
  };

  const transcribe = async () => {
    setLoading(true);
    setError("");
    setText("");

    const formData = new FormData();
    formData.append("file", file);
    formData.append("mode", mode);
    formData.append("language", language);

    try {
      const res = await fetch(`${API_URL}/api/transcribe`, {
        method: "POST",
        body: formData,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data.detail === "string" ? data.detail : "Transcription failed."
        );
      }
      setText(data.text);
    } catch (err) {
      setError(
        err instanceof TypeError
          ? "Cannot reach the server. Is the backend running?"
          : err.message
      );
    } finally {
      setLoading(false);
    }
  };

  const copyText = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const downloadText = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "transcript.txt";
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <main className="container">
      <header>
        <h1>Audio to Text</h1>
        <p>Upload or record audio and get the transcript.</p>
      </header>

      <section className="card">
        <label
          className="dropzone"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (!loading && !recording) selectFile(e.dataTransfer.files[0]);
          }}
        >
          <input
            type="file"
            accept=".mp3,.wav,.m4a,.mp4,.aac,.ogg,.opus,.flac,.aiff,.webm,.mpeg"
            disabled={loading || recording}
            onChange={(e) => selectFile(e.target.files[0])}
          />
          <strong>{file ? file.name : "Click or drop an audio file here"}</strong>
          <span>MP3, WAV, M4A, OGG, FLAC, WEBM (max 500 MB)</span>
        </label>

        <button
          className={`btn secondary ${recording ? "recording" : ""}`}
          onClick={recording ? stopRecording : startRecording}
          disabled={loading}
        >
          {recording ? "Stop recording" : "Record from microphone"}
        </button>

        {file && <audio controls src={audioUrl} />}

        <div className="options">
          <label>
            Mode
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="clean">Clean transcript</option>
              <option value="verbatim">Word for word</option>
              <option value="speakers">Speakers and timestamps</option>
            </select>
          </label>
          <label>
            Language (optional)
            <input
              type="text"
              placeholder="e.g. English, Hindi"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
            />
          </label>
        </div>

        <button
          className="btn primary"
          onClick={transcribe}
          disabled={!file || loading || recording}
        >
          {loading ? "Transcribing..." : "Convert to text"}
        </button>

        {error && <p className="error" role="alert">{error}</p>}
      </section>

      {text && (
        <section className="card">
          <div className="result-header">
            <h2>Transcript</h2>
            <div>
              <button className="btn secondary" onClick={copyText}>
                {copied ? "Copied!" : "Copy"}
              </button>
              <button className="btn secondary" onClick={downloadText}>
                Download
              </button>
            </div>
          </div>
          <textarea value={text} onChange={(e) => setText(e.target.value)} />
        </section>
      )}
    </main>
  );
}