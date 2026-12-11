(module
  (memory (export "memory") 1)
  (func (export "patchCost")
    (param $a i32) (param $b i32) (param $width i32) (param $height i32)
    (param $x i32) (param $y i32) (param $dx i32) (param $dy i32) (param $r i32)
    (result f64)
    (local $j i32) (local $i i32) (local $ax i32) (local $ay i32)
    (local $bx i32) (local $by i32) (local $ai i32) (local $bi i32)
    (local $valid i32) (local $c i32)
    (local $aa f64) (local $ab f64) (local $channel f64)
    (local $sum f64) (local $coverage f64)
    (local.set $j (i32.sub (i32.const 0) (local.get $r)))
    (loop $row
      (local.set $ay (i32.add (local.get $y) (local.get $j)))
      (local.set $by (i32.add (local.get $ay) (local.get $dy)))
      (if (i32.lt_u (local.get $ay) (local.get $height))
        (then
          (local.set $i (i32.sub (i32.const 0) (local.get $r)))
          (loop $column
            (local.set $ax (i32.add (local.get $x) (local.get $i)))
            (local.set $bx (i32.add (local.get $ax) (local.get $dx)))
            (if (i32.lt_u (local.get $ax) (local.get $width))
              (then
                (local.set $ai
                  (i32.add (local.get $a)
                    (i32.shl (i32.add (i32.mul (local.get $ay) (local.get $width)) (local.get $ax)) (i32.const 4))))
                (local.set $valid
                  (i32.and (i32.lt_u (local.get $bx) (local.get $width)) (i32.lt_u (local.get $by) (local.get $height))))
                (local.set $aa (f64.promote_f32 (f32.load offset=12 (local.get $ai))))
                (local.set $ab (f64.const 0))
                (if (local.get $valid)
                  (then
                    (local.set $bi
                      (i32.add (local.get $b)
                        (i32.shl (i32.add (i32.mul (local.get $by) (local.get $width)) (local.get $bx)) (i32.const 4))))
                    (local.set $ab (f64.promote_f32 (f32.load offset=12 (local.get $bi))))))
                (local.set $coverage (f64.add (local.get $coverage) (f64.max (local.get $aa) (local.get $ab))))
                (if (f64.gt (f64.add (local.get $aa) (local.get $ab)) (f64.const 0))
                  (then
                    (local.set $sum (f64.add (local.get $sum) (f64.mul (f64.const 2) (f64.abs (f64.sub (local.get $aa) (local.get $ab))))))
                    (local.set $c (i32.const 0))
                    (loop $rgb
                      (local.set $channel (f64.const 0))
                      (if (local.get $valid)
                        (then (local.set $channel (f64.promote_f32 (f32.load (i32.add (local.get $bi) (local.get $c)))))))
                      (local.set $sum (f64.add (local.get $sum)
                        (f64.abs (f64.sub (f64.promote_f32 (f32.load (i32.add (local.get $ai) (local.get $c)))) (local.get $channel)))))
                      (local.set $c (i32.add (local.get $c) (i32.const 4)))
                      (br_if $rgb (i32.lt_s (local.get $c) (i32.const 12))))))))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br_if $column (i32.le_s (local.get $i) (local.get $r))))))
      (local.set $j (i32.add (local.get $j) (i32.const 1)))
      (br_if $row (i32.le_s (local.get $j) (local.get $r))))
    (f64.div (local.get $sum) (f64.max (f64.const 1) (f64.mul (local.get $coverage) (f64.const 5))))))
