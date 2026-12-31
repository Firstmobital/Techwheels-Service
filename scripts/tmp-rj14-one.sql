SELECT id::text, status, output FROM ai_os_tasks WHERE id IN (
  '87111e1d-dcc0-4c77-9d47-33ac0e78f6fb'::uuid,
  '76d57c15-8bfc-4949-ad96-37139bf5bdae'::uuid,
  '5d009e9b-a95e-4218-99b7-2706314efad9'::uuid
);