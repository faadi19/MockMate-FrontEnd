import { useEffect, useState, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useAuth } from '../contexts/AuthContext';
import { handleGoogleAuth, type GoogleAuthMode, getAuthenticatedAxios } from '../utils/auth';
import Button from "../components/ui/Button";
import { useFaceVerification } from "../hooks/useFaceVerification";

declare const faceapi: any;

type ErrorUi = {
  title: string;
  message: string;
  primaryCta: { label: string; onClick: () => void };
  secondaryCta?: { label: string; onClick: () => void };
};

const GoogleCallbackPage = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { handleGoogleAuthCallback } = useAuth();
  const [errorUi, setErrorUi] = useState<ErrorUi | null>(null);
  const [loading, setLoading] = useState(true);
  const processingRef = useRef(false);


  // Face Verification State
  const [showFaceVerification, setShowFaceVerification] = useState(false);
  const [showCamera, setShowCamera] = useState(false);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [faceCaptureError, setFaceCaptureError] = useState<string | null>(null);
  const [isCapturing, setIsCapturing] = useState(false);

  // Load models via hook
  const { isModelsLoaded } = useFaceVerification({
    enabled: false,
    videoElement: videoRef.current,
  });


  // Sync camera stream
  useEffect(() => {
    if (cameraStream && videoRef.current) {
      videoRef.current.srcObject = cameraStream;
    }
  }, [cameraStream, showCamera]);

  const startCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      setCameraStream(stream);
      setShowCamera(true);
      setFaceCaptureError(null);
    } catch (err) {
      setFaceCaptureError("Could not access camera. Please allow permissions.");
    }
  };

  const stopCamera = () => {
    if (cameraStream) {
      cameraStream.getTracks().forEach(track => track.stop());
      setCameraStream(null);
    }
    setShowCamera(false);
  };

  const handleCaptureFace = async () => {
    if (!videoRef.current || videoRef.current.readyState < 2) {
      console.error("Video is not ready", videoRef.current?.readyState);
      setFaceCaptureError("Camera is not ready yet. Please wait a second.");
      return;
    }

    if (typeof faceapi === 'undefined') {
      console.error("faceapi is undefined");
      setFaceCaptureError("Face detection system is not loaded. Please refresh the page.");
      return;
    }

    if (!isModelsLoaded) {
      setFaceCaptureError("Face models are still loading. Please wait a moment.");
      return;
    }

    setFaceCaptureError(null);
    setIsCapturing(true);
    console.log("Starting face detection for registration...");

    try {
      // 1. Detect face
      const detection = await faceapi
        .detectSingleFace(videoRef.current)
        .withFaceLandmarks()
        .withFaceDescriptor();

      if (!detection) {
        console.warn("No face detected");
        setFaceCaptureError("Could not detect face. Please ensure your face is clearly visible and centered.");
        setIsCapturing(false);
        return;
      }

      console.log("Face detected, generating embedding...");
      const embedding = detection.descriptor;
      const embeddingArray = Array.from(embedding) as number[];

      stopCamera();

      // 2. Submit to backend
      await submitFaceRegistration(embeddingArray);

    } catch (err: any) {
      console.error("Capture process exception:", err);
      // Only set generic error if no specific error was set in submitFaceRegistration
      setIsCapturing(false);

      // If the error came from axios (submission), it would have been handled in submitFaceRegistration
      // But we check here just in case detection itself failed
      if (err.name !== 'AxiosError') {
        setFaceCaptureError("Face capture failed. " + (err.message || "Please try again."));
      }
    }
  };

  const submitFaceRegistration = async (embedding: number[]) => {
    try {
      console.log("Submitting face registration to backend...");
      const axiosAuth = getAuthenticatedAxios();

      const response = await axiosAuth.post('/api/auth/update-face', {
        faceEmbedding: embedding
      });
      console.log("Face registration successful:", response.data);

      // Update local storage user
      try {
        const userStr = localStorage.getItem('user');
        if (userStr) {
          const user = JSON.parse(userStr);
          user.hasFaceEmbedding = true;
          localStorage.setItem('user', JSON.stringify(user));
        }
      } catch (e) { console.warn("Failed to update local user state:", e); }

      navigate('/dashboard', { replace: true });

    } catch (err: any) {
      console.error("Backend face registration error:", err);
      const msg = err.response?.data?.message || err.message || "Face registration failed";
      setFaceCaptureError(msg);
      // Re-throw if needed, but we already set the error UI
    }
  };

  useEffect(() => {
    const handleCallback = async () => {
      // If already showing face verification or already processing, don't re-run auth check
      if (showFaceVerification || processingRef.current) return;

      processingRef.current = true;

      try {
        const hashParams = new URLSearchParams(
          typeof window !== 'undefined' ? window.location.hash.replace(/^#/, '') : ''
        );

        const token =
          searchParams.get('token') ||
          searchParams.get('authToken') ||
          searchParams.get('access_token') ||
          hashParams.get('token');

        const errorParam = searchParams.get('error') || searchParams.get('error_description');

        // Check for face embedding status from backend (sent as query param)
        const hasFaceEmbeddingParam = searchParams.get('hasFaceEmbedding');
        const isNewUserParam = searchParams.get('isNewUser');

        // Logic: Show face capture if strictly NO face embedding OR if it's a fresh signup (just to be safe)
        const hasFaceEmbedding = hasFaceEmbeddingParam === 'true';
        const isNewUser = isNewUserParam === 'true';

        const getMode = (): GoogleAuthMode | null => {
          const qsMode = searchParams.get('mode');
          if (qsMode === 'login' || qsMode === 'signup') return qsMode;
          try {
            const stored = sessionStorage.getItem('googleAuthMode');
            if (stored === 'login' || stored === 'signup') return stored;
          } catch { }
          return null;
        };

        const decodeParam = (val: string) => {
          try { return decodeURIComponent(val.replace(/\+/g, ' ')); } catch { return val; }
        };

        const buildErrorUi = (raw: string, mode: GoogleAuthMode | null): ErrorUi => {
          const decoded = decodeParam(raw).trim();
          const normalized = decoded.toLowerCase();
          const goLogin = () => navigate('/login', { replace: true });
          const goSignup = () => navigate('/signup', { replace: true });
          const retry = () => void handleGoogleAuth(mode ?? 'login');

          if (/already/.test(normalized)) {
            return {
              title: 'Account already exists',
              message: "Looks like you’ve already signed up with this email. Please sign in instead.",
              primaryCta: { label: 'Go to Login', onClick: goLogin },
              secondaryCta: { label: 'Try Again', onClick: retry },
            };
          }
          if (/(not found|no user|does not exist|not exist)/.test(normalized)) {
            return {
              title: 'Account not found',
              message: "We couldn’t find an account for this Google email. Please sign up first.",
              primaryCta: { label: 'Go to Signup', onClick: goSignup },
              secondaryCta: { label: 'Try Again', onClick: retry },
            };
          }
          return {
            title: 'Authentication failed',
            message: decoded || 'An error occurred.',
            primaryCta: { label: 'Go to Login', onClick: goLogin },
            secondaryCta: { label: 'Try Again', onClick: retry },
          };
        };

        if (errorParam) {
          setErrorUi(buildErrorUi(errorParam, getMode()));
          setLoading(false);
          return;
        }

        if (!token) {
          setErrorUi({
            title: 'Authentication failed',
            message: 'No authentication token received. Please try again.',
            primaryCta: { label: 'Go to Login', onClick: () => navigate('/login', { replace: true }) },
          });
          setLoading(false);
          return;
        }

        // Store token
        await handleGoogleAuthCallback(token);

        // Check if face verification is needed
        // Force capture ONLY if mode is 'signup' and:
        // 1. User is new (isNewUser=true)
        // 2. User has no face embedding (hasFaceEmbedding=false)
        const currentMode = getMode();
        if (currentMode === 'signup' && (!hasFaceEmbedding || isNewUser)) {
          console.log("Redirecting to Face Registration (Signup Mode)");
          setLoading(false);
          setShowFaceVerification(true);
          return;
        }

        // Redirect to dashboard immediately if face exists
        console.log("Face exists, redirecting to Dashboard");
        navigate('/dashboard', { replace: true });

      } catch (err: any) {
        console.error('Google OAuth callback error:', err);
        setErrorUi({
          title: 'Authentication failed',
          message: 'An error occurred during authentication.',
          primaryCta: { label: 'Go to Login', onClick: () => navigate('/login', { replace: true }) },
        });
        setLoading(false);
      }
    };

    handleCallback();
  }, [searchParams, navigate, handleGoogleAuthCallback, showFaceVerification]);

  return (
    <div className="relative bg-background min-h-screen flex items-center justify-center">
      <div className="w-[120vw] absolute top-[-30vh] left-[-5vw] h-[40vh] bg-gradient-to-r from-primary/80 to-secondary/80 rotate-[-6deg] custom-shadow"></div>

      <motion.div
        className="relative z-10 w-full max-w-md p-8"
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5 }}
      >
        {/* Loading State */}
        {loading && !errorUi && !showFaceVerification && (
          <div className="text-center">
            <div className="inline-block animate-spin rounded-full h-12 w-12 border-4 border-primary border-t-transparent mb-4"></div>
            <h2 className="font-size-24px font-poppins-semibold text-text-primary mb-2">
              Completing authentication...
            </h2>
            <p className="font-size-16px font-poppins-regular text-text-secondary">
              Please wait while we sign you in.
            </p>
          </div>
        )}

        {/* Error State */}
        {errorUi && (
          <div className="text-center bg-card p-8 rounded-xl border border-border shadow-lg">
            <div className="mb-4">
              <svg className="mx-auto h-12 w-12 text-error" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <h2 className="font-size-24px font-poppins-semibold text-text-primary mb-2">{errorUi.title}</h2>
            <p className="font-size-16px font-poppins-regular text-error mb-6">{errorUi.message}</p>
            <div className="flex gap-4 justify-center">
              <Button onClick={() => errorUi.primaryCta.onClick()}>{errorUi.primaryCta.label}</Button>
              {errorUi.secondaryCta && (
                <Button variant="outline" onClick={() => errorUi.secondaryCta?.onClick()}>{errorUi.secondaryCta.label}</Button>
              )}
            </div>
          </div>
        )}

        {/* Face Verification UI */}
        {showFaceVerification && (
          <div className="bg-card p-6 rounded-xl border border-border shadow-lg text-center">
            <h2 className="font-size-24px font-poppins-semibold text-text-primary mb-2">
              Identity Registration
            </h2>
            <p className="font-size-14px font-poppins-regular text-text-secondary mb-6">
              To complete your signup, please capture your face for identity registration.
            </p>

            <div className="space-y-4">
              {!showCamera ? (
                <div className="flex flex-col items-center gap-4">
                  <div className="bg-primary/5 p-4 rounded-full">
                    <svg className="w-12 h-12 text-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
                    </svg>
                  </div>
                  <Button onClick={startCamera} className="w-full">
                    Open Camera
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  <div className="relative aspect-video bg-black rounded-lg overflow-hidden border-2 border-primary/20">
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-full object-cover transform scale-x-[-1]"
                    />
                    {isCapturing && (
                      <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center pointer-events-none">
                        <div className="inline-block animate-spin rounded-full h-8 w-8 border-4 border-white border-t-transparent mb-2"></div>
                        <p className="text-white text-sm font-medium">Registering identity...</p>
                      </div>
                    )}
                  </div>

                  {faceCaptureError && (
                    <p className="text-xs text-error font-medium bg-error/10 p-2 rounded">
                      {faceCaptureError}
                    </p>
                  )}

                  <div className="flex gap-2 mt-2">
                    <Button
                      variant="outline"
                      className="flex-1"
                      onClick={stopCamera}
                      disabled={isCapturing}
                    >
                      Cancel
                    </Button>
                    <Button
                      className="flex-1"
                      onClick={handleCaptureFace}
                      disabled={isCapturing}
                    >
                      Capture & Continue
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )
        }

      </motion.div >
    </div >
  );
};

export default GoogleCallbackPage;
