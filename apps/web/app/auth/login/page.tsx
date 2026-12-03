import { AuthForm } from "../auth-form";

export default function LoginPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold">Log in</h1>
      <AuthForm mode="login" />
    </>
  );
}
