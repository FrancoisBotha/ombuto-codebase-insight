use std::fmt;

pub struct Car {
    pub name: String,
    engine: Engine,
    pub(crate) wheels: Vec<Wheel>,
    pub tags: HashMap<String, Tag>,
    count: u32,
}

pub struct Meters(pub f64);

pub trait Drivable: Movable + fmt::Debug {
    fn drive(&self) -> Status;
}

impl Car {
    pub fn start(&self) -> Option<Status> {
        None
    }

    fn stop(&mut self) {}
}

impl Drivable for Car {
    fn drive(&self) -> Status {
        Status::Ok
    }
}

impl fmt::Display for Car {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        Ok(())
    }
}

impl<T> From<T> for Car {
    fn from(_: T) -> Self {
        todo!()
    }
}

impl Default for Remote {
    fn default() -> Self {
        todo!()
    }
}
