//! 等相机回应时的计时。应用在后台时系统会挂起和相机的通信，相机想回也回不了，
//! 那段时间不能算进去，恢复后重新计时。

use std::{
    sync::{
        Mutex,
        mpsc::{Receiver, RecvTimeoutError},
    },
    time::{Duration, Instant},
};

pub(super) struct Clock(Mutex<State>);

struct State {
    suspended: bool,
    resumed: Option<Instant>,
}

impl Clock {
    pub(super) const fn new() -> Self {
        Self(Mutex::new(State {
            suspended: false,
            resumed: None,
        }))
    }

    pub(super) fn suspend(&self) {
        self.0.lock().unwrap().suspended = true;
    }

    pub(super) fn resume(&self) {
        *self.0.lock().unwrap() = State {
            suspended: false,
            resumed: Some(Instant::now()),
        };
    }

    /// 从 `since` 开始等，还能再等多久。挂起时一直是整段 `patience`。
    fn left(&self, since: Instant, patience: Duration) -> Duration {
        let state = self.0.lock().unwrap();
        if state.suspended {
            return patience;
        }
        let since = state.resumed.map_or(since, |resumed| resumed.max(since));
        patience.saturating_sub(since.elapsed())
    }

    pub(super) fn expired(&self, since: Instant, patience: Duration) -> bool {
        self.left(since, patience).is_zero()
    }

    /// 从 `since` 起等 `patience` 这么久，没等到返回 `None`。
    pub(super) fn receive<T>(
        &self,
        from: &Receiver<T>,
        since: Instant,
        patience: Duration,
    ) -> Option<T> {
        loop {
            match from.recv_timeout(self.left(since, patience)) {
                Ok(value) => return Some(value),
                Err(RecvTimeoutError::Disconnected) => return None,
                // 等的这段时间里可能进过后台，重新算过才知道是不是真的到点了。
                Err(RecvTimeoutError::Timeout) => {
                    if self.expired(since, patience) {
                        return None;
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{sync::mpsc, thread};

    use super::*;

    const PATIENCE: Duration = Duration::from_millis(400);

    #[test]
    fn 没有动静到点就放弃() {
        let (_sender, receiver) = mpsc::channel::<()>();
        let since = Instant::now();
        assert_eq!(Clock::new().receive(&receiver, since, PATIENCE), None);
        assert!(since.elapsed() >= PATIENCE);
    }

    #[test]
    fn 在后台的时间不算而且恢复后重新计时() {
        let clock = Clock::new();
        let (sender, receiver) = mpsc::channel();
        let since = Instant::now();
        clock.suspend();
        thread::scope(|scope| {
            scope.spawn(|| {
                thread::sleep(PATIENCE * 2);
                clock.resume();
                thread::sleep(PATIENCE / 8);
                sender.send(()).unwrap();
            });
            assert_eq!(clock.receive(&receiver, since, PATIENCE), Some(()));
        });
        // 恢复之后相机还是不出声，照样要放弃。
        clock.resume();
        let resumed = Instant::now();
        assert_eq!(clock.receive(&receiver, since, PATIENCE), None);
        assert!(resumed.elapsed() >= PATIENCE / 2);
    }
}
