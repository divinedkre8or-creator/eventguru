import { useState, useEffect } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Eye, EyeOff, Loader2, AlertCircle, RefreshCw, CheckCircle2, KeyRound } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { ThemeToggle } from "@/components/ThemeToggle";
import { SEOHead } from "@/components/seo/SEOHead";
import { BrandLogo } from "@/components/brand/BrandLogo";
import { supabase } from "@/integrations/supabase/client";

const Login = () => {
  const [searchParams] = useSearchParams();
  const urlEmail = searchParams.get("email") || "";

  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState(urlEmail);
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [resendingEmail, setResendingEmail] = useState(false);
  const [resendSuccess, setResendSuccess] = useState(false);

  // Forgot Password modal state
  const [isForgotOpen, setIsForgotOpen] = useState(false);
  const [resetEmail, setResetEmail] = useState("");
  const [sendingReset, setSendingReset] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  // Set New Password (Recovery Flow) state
  const [isNewPasswordOpen, setIsNewPasswordOpen] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [updatingPassword, setUpdatingPassword] = useState(false);

  const { signIn, user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  useEffect(() => {
    if (window.location.hash.includes("type=recovery")) {
      setIsNewPasswordOpen(true);
      return;
    }

    const { data: authListener } = supabase.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") {
        setIsNewPasswordOpen(true);
      }
    });

    return () => {
      authListener?.subscription?.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (user && !isNewPasswordOpen && !window.location.hash.includes("type=recovery")) {
      navigate("/dashboard");
    }
  }, [user, navigate, isNewPasswordOpen]);

  useEffect(() => {
    if (urlEmail) {
      setEmail(urlEmail);
    }
  }, [urlEmail]);

  const handleResendVerification = async () => {
    if (!email) return;
    setResendingEmail(true);
    setResendSuccess(false);
    try {
      const { error } = await supabase.auth.resend({
        type: "signup",
        email: email.trim(),
      });
      if (error) {
        toast({ variant: "destructive", title: "Resend failed", description: error.message });
      } else {
        setResendSuccess(true);
        toast({ title: "Email sent", description: "Verification email resent. Please check your inbox and spam folder." });
      }
    } catch (err: any) {
      toast({ variant: "destructive", title: "Error", description: err.message || "Failed to resend email." });
    } finally {
      setResendingEmail(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetEmail = resetEmail.trim() || email.trim();
    if (!targetEmail) {
      toast({ variant: "destructive", title: "Email required", description: "Please enter your account email address." });
      return;
    }
    setSendingReset(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(targetEmail, {
        redirectTo: `${window.location.origin}/login`,
      });
      if (error) {
        toast({ variant: "destructive", title: "Reset failed", description: error.message });
      } else {
        setResetSent(true);
        toast({ title: "Reset link sent", description: "Check your email inbox and spam folder for the password reset link." });
      }
    } catch (err: any) {
      toast({ variant: "destructive", title: "Error", description: err.message || "Failed to send reset link." });
    } finally {
      setSendingReset(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPassword || newPassword.length < 6) {
      toast({ variant: "destructive", title: "Invalid password", description: "Password must be at least 6 characters." });
      return;
    }
    setUpdatingPassword(true);
    try {
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) throw error;
      toast({ title: "Password updated!", description: "Your new password is saved. Welcome back!" });
      setIsNewPasswordOpen(false);
      navigate("/dashboard");
    } catch (err: any) {
      toast({ variant: "destructive", title: "Update failed", description: err.message || "Failed to update password." });
    } finally {
      setUpdatingPassword(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;
    setLoginError(null);
    setResendSuccess(false);
    setSubmitting(true);
    const { error } = await signIn(email.trim(), password);
    setSubmitting(false);
    if (error) {
      setLoginError(error);
      toast({ variant: "destructive", title: "Login failed", description: error });
    } else {
      navigate("/dashboard");
    }
  };

  return (
    <div className="min-h-screen bg-background flex flex-col font-sans text-foreground antialiased">
      <SEOHead
        title="Log In to Your Account"
        description="Sign in to your EventRally organizer dashboard to manage ticket sales, door check-in, and attendee marketing."
        canonicalPath="/login"
      />
      {/* Top Bar */}
      <header className="w-full border-b border-border bg-card/90 backdrop-blur-md">
        <div className="max-w-[1440px] mx-auto px-4 md:px-8 h-16 flex items-center justify-between">
          <Link to={user ? "/dashboard" : "/"} className="flex items-center gap-1 hover:opacity-90 transition-opacity" aria-label={user ? "EventRally Dashboard" : "EventRally Home"}>
            <BrandLogo />
          </Link>
          <ThemeToggle />
        </div>
      </header>

      {/* Main Content */}
      <div className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-sm">
          {/* Header */}
          <div className="text-center mb-8 space-y-2">
            <div className="flex items-center gap-2 justify-center">
              <div className="w-2.5 h-2.5 bg-secondary rounded-xs"></div>
              <span className="text-secondary font-mono text-[11px] font-bold tracking-widest uppercase">
                WELCOME BACK
              </span>
            </div>
            <h1 className="font-heading text-3xl font-black text-foreground tracking-tight">
              Log In
            </h1>
            <p className="text-sm text-muted-foreground font-medium">
              Sign in to manage your events and attendees
            </p>
          </div>

          {/* Inline Error Alert */}
          {loginError && (
            <div className="mb-5 p-3.5 rounded-xl bg-destructive/10 border border-destructive/20 text-destructive text-xs space-y-2">
              <div className="flex items-center gap-2 font-bold">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>Unable to Sign In</span>
              </div>
              <p className="leading-relaxed pl-6">{loginError}</p>

              {loginError.toLowerCase().includes("email not confirmed") && (
                <div className="pl-6 pt-1 space-y-2">
                  <p className="text-[11px] text-foreground/80">
                    Your email address needs to be confirmed before logging in. Check your inbox and spam folder, or click below:
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleResendVerification}
                    disabled={resendingEmail}
                    className="w-full text-xs font-semibold h-9 gap-1.5 border-border bg-background text-foreground"
                  >
                    {resendingEmail ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Sending verification email...</span>
                      </>
                    ) : (
                      <>
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Resend Verification Email</span>
                      </>
                    )}
                  </Button>
                </div>
              )}
            </div>
          )}

          {resendSuccess && (
            <div className="mb-5 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs flex items-center gap-2 font-medium">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>Verification email sent! Check your inbox to confirm your account.</span>
            </div>
          )}

          {/* Form */}
          <form className="space-y-4" onSubmit={handleSubmit}>
            <div className="space-y-2">
              <Label className="text-xs font-bold text-foreground">Email</Label>
              <Input
                type="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="bg-background border-border text-foreground placeholder:text-muted-foreground/50 focus-visible:ring-primary h-11 rounded-lg"
                required
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-bold text-foreground">Password</Label>
                <button
                  type="button"
                  onClick={() => {
                    setResetEmail(email.trim());
                    setResetSent(false);
                    setIsForgotOpen(true);
                  }}
                  className="text-secondary text-xs font-bold hover:opacity-80 transition-opacity cursor-pointer"
                >
                  Forgot password?
                </button>
              </div>
              <div className="relative">
                <Input
                  type={showPassword ? "text" : "password"}
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="bg-background border-border text-foreground placeholder:text-muted-foreground/50 focus-visible:ring-primary h-11 pr-10 rounded-lg"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <Button
              type="submit"
              variant="secondary"
              disabled={submitting}
              className="w-full font-bold text-sm h-11 rounded-lg transition-all shadow-sm mt-2"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : "Log In"}
            </Button>
          </form>

          {/* Divider */}
          <div className="my-6 border-t border-border"></div>

          <p className="text-center text-muted-foreground text-sm font-medium">
            Don't have an account?{" "}
            <Link to="/signup" className="text-secondary font-bold hover:opacity-80 transition-opacity">
              Sign up
            </Link>
          </p>
        </div>
      </div>

      {/* Footer */}
      <footer className="border-t border-border py-6 px-4 text-center text-xs text-muted-foreground flex flex-wrap items-center justify-center gap-3">
        <span>© 2026 EventRally. All rights reserved.</span>
        <span>•</span>
        <Link to="/terms" className="hover:text-foreground">Terms</Link>
        <Link to="/privacy" className="hover:text-foreground">Privacy</Link>
        <Link to="/cookies" className="hover:text-foreground">Cookies</Link>
      </footer>

      {/* Forgot Password Dialog */}
      <Dialog open={isForgotOpen} onOpenChange={setIsForgotOpen}>
        <DialogContent className="max-w-md w-full p-6 bg-card border-border rounded-2xl shadow-2xl font-sans">
          <DialogHeader className="text-left space-y-1">
            <div className="flex items-center gap-2">
              <span className="p-1.5 rounded-lg bg-secondary/10 text-secondary">
                <KeyRound className="w-4 h-4" />
              </span>
              <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-muted-foreground">
                ACCOUNT RECOVERY
              </span>
            </div>
            <DialogTitle className="font-heading text-lg font-black tracking-tight text-foreground">
              Reset Your Password
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground leading-relaxed">
              Enter your registered email address. We'll send you a secure link to reset your password and recover your account.
            </DialogDescription>
          </DialogHeader>

          {resetSent ? (
            <div className="py-4 space-y-3">
              <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Password reset link sent!</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Please check your inbox (and spam/junk folder) for instructions to reset your password.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsForgotOpen(false)}
                className="w-full text-xs font-bold h-10 rounded-xl"
              >
                Close
              </Button>
            </div>
          ) : (
            <form onSubmit={handleResetPassword} className="space-y-4 pt-2">
              <div className="space-y-1.5">
                <Label className="text-xs font-bold text-foreground">Account Email</Label>
                <Input
                  type="email"
                  placeholder="you@example.com"
                  value={resetEmail}
                  onChange={(e) => setResetEmail(e.target.value)}
                  className="bg-background border-border text-foreground h-11 rounded-xl text-xs"
                  required
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setIsForgotOpen(false)}
                  className="text-xs font-semibold h-10 px-4 rounded-xl"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="secondary"
                  disabled={sendingReset || !resetEmail.trim()}
                  className="text-xs font-bold h-10 px-5 rounded-xl shadow-sm"
                >
                  {sendingReset ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                      Sending...
                    </>
                  ) : (
                    "Send Reset Link"
                  )}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Set New Password Dialog (After Recovery Verification) */}
      <Dialog open={isNewPasswordOpen} onOpenChange={setIsNewPasswordOpen}>
        <DialogContent className="max-w-md w-full p-6 bg-card border-border rounded-2xl shadow-2xl font-sans">
          <DialogHeader className="text-left space-y-1">
            <div className="flex items-center gap-2">
              <span className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-500">
                <KeyRound className="w-4 h-4" />
              </span>
              <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-muted-foreground">
                ACCOUNT RECOVERY VERIFIED
              </span>
            </div>
            <DialogTitle className="font-heading text-lg font-black tracking-tight text-foreground">
              Choose a New Password
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground leading-relaxed">
              Your identity has been verified. Enter a new password below to secure your account and enter your dashboard.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleUpdatePassword} className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-foreground">New Password</Label>
              <Input
                type="password"
                placeholder="At least 6 characters"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="bg-background border-border text-foreground h-11 rounded-xl text-xs"
                minLength={6}
                required
                autoFocus
              />
            </div>

            <Button
              type="submit"
              variant="secondary"
              disabled={updatingPassword || !newPassword || newPassword.length < 6}
              className="w-full text-xs font-bold h-11 rounded-xl shadow-sm mt-2"
            >
              {updatingPassword ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                  Saving New Password...
                </>
              ) : (
                "Save Password & Open Dashboard"
              )}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Login;
