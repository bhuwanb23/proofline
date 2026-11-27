import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { HandoffForm, type HandoffFormValues } from "../components/handoff/HandoffForm";
import { LearnMoreDialog } from "../components/handoff/LearnMoreDialog";
import { AppShell } from "../components/layout/AppShell";
import { useHandoffVerification } from "../hooks/useHandoffVerification";

export function HomeScreen() {
  const { verify } = useHandoffVerification();
  const navigate = useNavigate();
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (values: HandoffFormValues) => {
    setSubmitting(true);
    try {
      // Navigate first so the processing screen is mounted and showing progress
      // before the first await resolves. The alternative — wait, then navigate —
      // leaves the user staring at a dead form during the model download, which
      // is the longest step in the whole flow.
      const promise = verify(values);
      navigate("/verify/pending");
      const { handoffId } = await promise;
      navigate(`/verify/${handoffId}`, { replace: true });
    } catch {
      setSubmitting(false);
      navigate("/", { replace: true });
    }
  };

  return (
    <AppShell>
      <div className="mb-8">
        <h1 className="text-2xl font-semibold tracking-tight">Verify a developer handoff</h1>
        <p className="mt-1.5 text-sm text-slate-400">
          Fact-check claims against evidence extracted from the code itself.
        </p>
      </div>

      <div className="rounded-xl border border-white/10 bg-slate-900/40 p-5 sm:p-7">
        <HandoffForm onSubmit={handleSubmit} submitting={submitting} />
      </div>

      <LearnMoreDialog />
    </AppShell>
  );
}
