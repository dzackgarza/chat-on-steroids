Add-Type -AssemblyName System.Windows.Forms
$log = $env:SPECIMEN_LOG
function Note($t) { [IO.File]::AppendAllText($log, "$t`n") }
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Specimen probe'
$form.StartPosition = 'Manual'
$form.SetBounds(120, 120, 480, 240)
$box = New-Object System.Windows.Forms.TextBox
$box.AccessibleName = 'Specimen'
$box.Dock = 'Top'
$box.Add_KeyDown({ Note "down $($_.KeyData) sel=$($box.SelectionStart)+$($box.SelectionLength) text=$($box.Text)" })
$box.Add_KeyUp({ Note "up $($_.KeyData) sel=$($box.SelectionStart)+$($box.SelectionLength) clip=[$([System.Windows.Forms.Clipboard]::GetText())]" })
$box.Add_MouseDown({ Note "mouse $($_.X),$($_.Y)" })
$box.Add_GotFocus({ Note 'focus' })
$form.Add_Activated({ Note 'activated' })
$form.Add_Deactivate({ Note 'deactivated' })
$form.Controls.Add($box)
[void]$form.ShowDialog()
