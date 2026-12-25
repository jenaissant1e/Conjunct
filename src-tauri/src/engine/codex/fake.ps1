# Stands in for "codex app-server" in tests: same messages, no internet, no account.
$ErrorActionPreference = 'Stop'
function Say($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Depth 12 -Compress)); [Console]::Out.Flush() }
function Note($m, $p) { Say @{ method = $m; params = $p } }
$policy = $env:FAKE_POLICY
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $q = $line | ConvertFrom-Json
  switch ($q.method) {
    'initialize' { Say @{ id = $q.id; result = @{ userAgent = 'fake' } } }
    'account/read' { Say @{ id = $q.id; result = @{ account = @{ type = 'chatgpt'; email = 'x'; planType = 'plus' }; requiresOpenaiAuth = $true } } }
    'model/list' { Say @{ id = $q.id; result = @{ data = @(@{ id = 'gpt-a'; model = 'gpt-a'; displayName = 'gpt-a'; hidden = $false; supportedReasoningEfforts = @(@{ reasoningEffort = 'low' }, @{ reasoningEffort = 'high' }); defaultReasoningEffort = 'high'; inputModalities = @('text', 'image') }); nextCursor = $null } } }
    'account/rateLimits/read' { Say @{ id = $q.id; result = @{ rateLimits = @{ limitId = 'codex'; primary = @{ usedPercent = 12; windowDurationMins = 300; resetsAt = 1800000000 } } } } }
    { $_ -in 'thread/start', 'thread/resume' } {
      $p = if ($policy) { $policy } else { $q.params.approvalPolicy }
      $box = if ($q.params.sandbox -eq 'read-only') { 'readOnly' } else { 'workspaceWrite' }
      Say @{ id = $q.id; result = @{ thread = @{ id = 't1' }; approvalPolicy = $p; sandbox = @{ type = $box } } }
    }
    'turn/start' {
      Say @{ id = $q.id; result = @{ turn = @{ id = 'u1' } } }
      Note 'item/started' @{ threadId = 't1'; turnId = 'u1'; item = @{ type = 'commandExecution'; id = 'c1'; command = 'powershell.exe -Command ''git status'''; cwd = 'C:\p'; status = 'inProgress' } }
      Say @{ id = 900; method = 'item/commandExecution/requestApproval'; params = @{ kind = 'command'; threadId = 't1'; turnId = 'u1'; itemId = 'c1'; command = 'powershell.exe -Command ''git status'''; cwd = 'C:\p' } }
      $a = [Console]::In.ReadLine() | ConvertFrom-Json
      Say @{ id = 901; method = 'item/permissions/requestApproval'; params = @{ threadId = 't1'; turnId = 'u1'; itemId = 'c2' } }
      $b = [Console]::In.ReadLine() | ConvertFrom-Json
      $granted = @($b.result.permissions.PSObject.Properties).Count
      Note 'item/agentMessage/delta' @{ threadId = 'other'; turnId = 'u9'; itemId = 'm0'; delta = 'not ours' }
      Note 'item/agentMessage/delta' @{ threadId = 't1'; turnId = 'u1'; itemId = 'm1'; delta = "$($a.id) $($a.result.decision) $($b.result.scope) $granted" }
      Note 'thread/tokenUsage/updated' @{ threadId = 't1'; turnId = 'u1'; tokenUsage = @{ total = @{ inputTokens = 1100; cachedInputTokens = 600; outputTokens = 150; reasoningOutputTokens = 40 }; last = @{ totalTokens = 150; inputTokens = 100; cachedInputTokens = 60; outputTokens = 50; reasoningOutputTokens = 10 }; modelContextWindow = 9000 } }
      Note 'turn/completed' @{ threadId = 't1'; turn = @{ id = 'u1'; status = 'completed'; error = $null } }
    }
  }
}
