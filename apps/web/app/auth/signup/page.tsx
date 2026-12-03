import { AuthForm } from "../auth-form";

export default function SignupPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold">Sign up</h1>
      <AuthForm mode="signup" />
    </>
  );
}
