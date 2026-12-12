use std::io::{self, Read};

fn main() -> io::Result<()> {
    let mut answer = String::new();
    io::stdin().read_to_string(&mut answer)?;
    serde_json::to_writer(io::stdout(), &cos_continuation::check(&answer))?;
    Ok(())
}
