//! Spatial sound per playback device. Without arguments it only reads and says how long that takes.
//! `cargo run --example spatial_switch -- <part of the device's name> <off | GUID>` switches one: real, and audible.
use freeseries::engine::AudioBackend;
use freeseries::platform::spatial::{SpatialSound, WindowsSpatial};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    for d in freeseries::platform::native::Native.outputs().unwrap() {
        if let [name, format] = &args[..] {
            if d.name.contains(name.as_str()) {
                println!("{}: {:?}", d.name, WindowsSpatial.set(&d.id, format));
            }
        }
        let start = std::time::Instant::now();
        let state = WindowsSpatial.read(&d.id);
        println!("{} ({:.1} ms): {state:?}", d.name, start.elapsed().as_secs_f64() * 1000.0);
    }
}
